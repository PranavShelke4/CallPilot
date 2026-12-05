import type { PinnedStory } from '@shared/context'
/**
 * Answers for the overlay's Answer tab.
 *
 * run()        snapshots the last ~6 turns, the points the user already made, and the detected
 *              (or typed) question, builds the prompt and streams the answer
 * regenerate() re-answers from the same snapshot, or runs a footer action on it:
 *              Expand   2–3 more points or an example, appended to the same answer
 *              Deeper   senior-level depth on the quality lane, under the answer's divider
 *              Shorter  rewritten as one sentence + 2 bullets
 *              All of them reuse the answer's documents and the cached prompt prefix, so they
 *              stream at once (no new document search).
 * stop()       cancels the answer in progress (its partial text is kept)
 *
 * Every answer is a new history entry. Answers you start (Ctrl+Enter, Ask, actions, Regenerate)
 * cancel everything still running, which then ends as 'cancelled'.
 *
 * The speed pipeline (src/main/speed) drives answers through answerQuestion() / showBank() /
 * promote() / discard() / abort(): drafts on the fast lane, Deeper answers on the quality lane
 * under their parent. At most one stream runs per lane.
 */
import { randomUUID } from 'node:crypto'
import {
  ANSWER_HISTORY_LIMIT,
  ASSIST_WINDOW_SECONDS,
  type AnswerEntry,
  type AnswerKind,
  type AnswerSource,
  type AnswerState,
  type AssistEvent,
  type LengthAdjust,
  type RegenerateAdjust
} from '@shared/assist'
import { ANSWER_LENGTHS, type AnswerLength } from '@shared/answers'
import type { LlmLane } from '@shared/llmModels'
import { questionType, type QuestionType } from '@shared/questionType'
import { detectCodingKind, type CodingLanguage } from '@shared/coding'
import type { TranscriptSegment } from '@shared/transcript'
import {
  buildPrompt,
  type ActionTemplate,
  type BuiltPrompt,
  type DocSnippet,
  type PromptInput
} from '../llm/promptBuilder'
import type { Attachment } from '../attachments'
import type { AnswerUsage } from '../llm/service'
import { LlmError, type ChatMsg, type PdfDocument } from '../llm/types'
import {
  alreadySaidPoints,
  assistQuestion,
  detectQuestion,
  formatTranscript,
  lastTurns,
  recentSegments,
  sessionTranscript
} from './context'

/** Everything the prompt needs besides the transcript and question, plus Coding mode. */
export type PromptSettings = Omit<PromptInput, 'transcript' | 'question' | 'coding'> & {
  codingMode?: { enabled: boolean; language: CodingLanguage } | undefined
}

/** The last `n` lines of a formatted transcript, as a search query. */
function lastLines(transcript: string, n: number): string {
  return transcript.split('\n').slice(-n).join('\n')
}

/** The last thing Them said in a formatted transcript (for spotting coding questions). */
function lastThemLine(transcript: string): string {
  const lines = transcript.split('\n').filter((l) => l.startsWith('Them: '))
  return lines[lines.length - 1]?.slice('Them: '.length) ?? ''
}

export interface AssistDeps {
  /** Streams an answer (LlmService.assist: starting one cancels the previous). */
  stream(req: {
    /** The answer id (latency marks). */
    id: string
    /** The lane that streams it: a new stream on a lane cancels that lane's previous one. */
    lane: LlmLane
    /** Cancels just this answer. */
    signal: AbortSignal
    /** Session-static, byte-stable start of the system prompt (provider prompt cache). */
    systemPrefix: string
    system: string
    messages: ChatMsg[]
    maxTokens: number
    images?: Buffer[]
    documents?: PdfDocument[]
    onUsage?: (usage: AnswerUsage) => void
  }): AsyncIterable<string>
  /** Cancels the stream on `lane`, or every stream. */
  cancel(lane?: LlmLane): void
  transcript(): readonly TranscriptSegment[]
  settings(): PromptSettings
  emit(event: AssistEvent): void
  /**
   * Document search: the most relevant document chunks for a query, or null when it can't
   * run (then the documents from settings() are used as they are).
   */
  retrieve?(query: string): Promise<DocSnippet[] | null>
  /** The question detector's latest question, if recent enough to answer, and when it came. */
  detectedQuestion?(): { question: string; detectedAt: number } | null
  /** Called when an answer starts or the last running one ends. */
  onBusyChange?(busy: boolean): void
  /** A story the user pinned (Context tab) for the next answer, if any. */
  pinnedStory?(): PinnedStory | null
  /** An answer that used the pinned story finished (the pin clears). */
  onPinnedStoryUsed?(id: string): void
  now?(): number
  newId?(): string
}

interface Snapshot {
  /** The last ~6 turns (quick actions: their own window). */
  transcript: string
  /** Points the user already made, before those turns. */
  alreadySaid?: string[] | undefined
  /** The classifier's label for the question, when it has one. */
  questionType?: QuestionType | undefined
  question: string | null
  action?: ActionTemplate | undefined
  /** Screenshots and files sent with it (kept so Regenerate sends them again). */
  attachments?: Attachment[] | undefined
  /** Deeper: more detail, trade-offs and an example. */
  deep?: boolean | undefined
  /**
   * The document snippets the answer used (set once found): follow-ups reuse them, so they
   * skip the search and send the same per-request prompt.
   */
  docs?: DocSnippet[] | undefined
  /** A follow-up on the answer's text: continue it (Expand) or rewrite it (Shorter). */
  followUp?: { kind: 'expand' | 'shorter'; previous: string } | undefined
  /** Chat: the typed message and the answer that was on screen. */
  chat?: PromptInput['chat']
  /** A coding question on both lanes: the fast lane's approach, or the quality lane's code. */
  codingPart?: 'approach' | 'full' | undefined
  /**
   * The story pinned for this answer (set when it starts; null: none). Copies of the snapshot
   * (Regenerate, Expand, Shorter, Deeper) keep it.
   */
  pinnedStory?: PinnedStory | null | undefined
}

/** Added to the system prompt for Deeper (quality lane). */
export const DEEPER_INSTRUCTION =
  'Go deeper than a normal answer, at senior-level depth: the trade-offs behind each choice, concrete numbers (scale, latency, cost, limits), and the edge cases and how you would handle them. Keep it speakable and well structured.'
export const DEEPER_MAX_TOKENS = 2500

/** Expand: the model continues its own answer (sent after it, as the next user turn). */
export const EXPAND_INSTRUCTION =
  'Continue the same answer: add 2–3 more points or one concrete example that build on what you said. Don’t repeat, restate or rewrite anything above; start directly with the new content, in the same format and voice.'
export const EXPAND_MAX_TOKENS = 450

/** Shorter: the model rewrites its own answer. */
export const SHORTER_INSTRUCTION =
  'Rewrite your answer as one sentence followed by exactly 2 bullets ("- "): the key point, then the two most important details. Nothing else.'
export const SHORTER_MAX_TOKENS = 220

const ACTIVE: ReadonlySet<AnswerState> = new Set(['thinking', 'streaming'])

/** One length step shorter or longer, or null at the end of the scale. */
export function stepLength(length: AnswerLength, adjust: LengthAdjust): AnswerLength | null {
  const index = ANSWER_LENGTHS.indexOf(length) + (adjust === 'shorter' ? -1 : 1)
  return ANSWER_LENGTHS[index] ?? null
}

export class AssistController {
  private entries: AnswerEntry[] = []
  private snapshots = new Map<string, Snapshot>()
  private usage = new Map<string, AnswerUsage>()
  /** The answer started last on each lane; an older one still searching documents must not start. */
  private latest: Record<LlmLane, string | null> = { quality: null, fast: null }
  /** Per answer: cancels just that one. */
  private aborts = new Map<string, AbortController>()
  private busy = false

  constructor(private readonly deps: AssistDeps) {}

  history(): AnswerEntry[] {
    return this.entries.map((e) => ({ ...e }))
  }

  /** Model and tokens of a finished answer (for saving it). */
  usageFor(id: string): AnswerUsage | undefined {
    return this.usage.get(id)
  }

  /**
   * Answers the current conversation. With `question` (typed, clicked or auto-answered),
   * that question is answered; otherwise the detected one or the transcript's latest.
   */
  run(
    options: {
      question?: string | undefined
      source?: 'ask' | 'detected' | 'auto' | undefined
      attachments?: Attachment[] | undefined
    } = {}
  ): string {
    const all = this.deps.transcript()
    const typed = options.question?.trim()
    const language = this.deps.settings().language
    // Ctrl+Enter: the question in Them's latest turn. Without a clear one there, the answer
    // works from the last ~60 s of conversation (and its latest question, if it has one).
    const turnQuestion =
      typed || assistQuestion(all, this.deps.detectedQuestion?.() ?? null, language)
    const cutoff = (this.deps.now?.() ?? Date.now()) - ASSIST_WINDOW_SECONDS * 1000
    const recent = turnQuestion
      ? null
      : recentSegments(all, cutoff + ASSIST_WINDOW_SECONDS * 1000, ASSIST_WINDOW_SECONDS * 1000)
    const question =
      turnQuestion ||
      (recent
        ? detectQuestion(
            recent.filter((s) => s.end >= cutoff),
            language
          )
        : null)
    const segments = recent ?? lastTurns(all)
    const snapshot: Snapshot = {
      transcript: formatTranscript(segments),
      alreadySaid: alreadySaidPoints(all),
      question,
      // The question's type (the classifier's heuristics): coding questions get the coding
      // structure and both lanes.
      ...(question ? { questionType: questionType(question) } : {}),
      attachments: options.attachments
    }
    const source: AnswerSource = typed ? (options.source ?? 'ask') : 'assist'
    this.deps.cancel()
    const settings = this.deps.settings()
    const coding = this.codingFor(snapshot, settings)
    if (coding && coding.kind !== 'auto') {
      // Both lanes: the fast lane's approach at once, the quality lane's code under it.
      const id = this.start(
        { ...snapshot, codingPart: 'approach' },
        settings.answer.length,
        source,
        {
          lane: 'fast'
        }
      )
      this.start({ ...snapshot, codingPart: 'full' }, settings.answer.length, source, {
        lane: 'quality',
        kind: 'deep',
        parentId: id
      })
      return id
    }
    return this.start(snapshot, settings.answer.length, source)
  }

  /**
   * Speed pipeline: answers `question` on a lane as a draft, an answer or a Deeper answer under
   * `parentId`. Cancels only that lane's previous stream.
   */
  answerQuestion(options: {
    question: string
    lane: LlmLane
    kind: Extract<AnswerKind, 'draft' | 'answer' | 'deep'>
    parentId?: string | undefined
    questionType?: QuestionType | undefined
  }): string {
    const all = this.deps.transcript()
    const deep = options.kind === 'deep'
    const snapshot: Snapshot = {
      transcript: formatTranscript(lastTurns(all)),
      alreadySaid: alreadySaidPoints(all),
      question: options.question,
      questionType: options.questionType ?? questionType(options.question),
      deep
    }
    // Coding / system design: the fast lane gives the approach, the quality lane (the pipeline
    // starts it as the "deep" child) the full answer with the code.
    const coding = this.codingFor(snapshot, this.deps.settings())
    if (coding && coding.kind !== 'auto') {
      if (deep) {
        snapshot.deep = false
        snapshot.codingPart = 'full'
      } else if (options.lane === 'fast') {
        snapshot.codingPart = 'approach'
      }
    }
    return this.start(
      snapshot,
      deep ? 'long' : this.deps.settings().answer.length,
      deep ? 'deeper' : 'auto',
      {
        lane: options.lane,
        kind: options.kind,
        parentId: options.parentId
      }
    )
  }

  /** Speed pipeline: a prepared answer from the bank, shown at once (no stream). */
  showBank(question: string, text: string): string {
    const entry: AnswerEntry = {
      id: this.deps.newId?.() ?? randomUUID(),
      question,
      text,
      state: 'done',
      length: this.deps.settings().answer.length,
      source: 'auto',
      kind: 'bank',
      createdAt: this.deps.now?.() ?? Date.now()
    }
    this.add(entry, { transcript: '', question })
    return entry.id
  }

  /** Speed pipeline: the draft stands; it becomes the answer (keeps streaming). */
  promote(id: string, question: string): void {
    const entry = this.entries.find((e) => e.id === id)
    if (!entry) return
    entry.kind = 'answer'
    entry.question = question
    const snapshot = this.snapshots.get(id)
    if (snapshot) snapshot.question = question
    this.deps.emit({ type: 'meta', id, kind: 'answer', question })
  }

  /** Cancels one answer; its text so far stays. */
  abort(id: string): void {
    this.aborts.get(id)?.abort()
  }

  /** Whether the answer is still thinking or streaming. */
  isLive(id: string): boolean {
    const entry = this.entries.find((e) => e.id === id)
    return !!entry && ACTIVE.has(entry.state)
  }

  /** Cancels an answer and takes it off screen (a draft for a turn that went on). */
  discard(id: string): void {
    this.abort(id)
    const index = this.entries.findIndex((e) => e.id === id)
    if (index === -1) return
    this.entries.splice(index, 1)
    this.snapshots.delete(id)
    this.usage.delete(id)
    this.aborts.delete(id)
    this.deps.emit({ type: 'removed', id })
    this.updateBusy()
  }

  /**
   * Chat (Ctrl+Shift+Space): a message typed to the assistant ("make that answer simpler",
   * "what's their tech stack?"), answered with the whole session's transcript, the profile,
   * session plan and documents, and the answer on screen (`onScreenId`).
   */
  chat(options: {
    message: string
    onScreenId?: string | undefined
    attachments?: Attachment[] | undefined
  }): string {
    const message = options.message.trim()
    const onScreen = options.onScreenId
      ? this.entries.find((e) => e.id === options.onScreenId && e.text.trim())
      : undefined
    this.deps.cancel()
    return this.start(
      {
        transcript: sessionTranscript(this.deps.transcript()),
        question: message,
        attachments: options.attachments,
        chat: {
          message,
          ...(onScreen
            ? {
                onScreen: {
                  question: onScreen.question ?? onScreen.action ?? undefined,
                  text: onScreen.text
                }
              }
            : {})
        }
      },
      this.deps.settings().answer.length,
      'ask'
    )
  }

  /** Runs a quick action on the transcript it needs (recent minutes or the whole session). */
  runAction(
    action: ActionTemplate,
    attachments?: Attachment[],
    source: 'action' | 'screenshot' = 'action'
  ): string {
    this.deps.cancel()
    const all = this.deps.transcript()
    const transcript =
      action.context.kind === 'session'
        ? sessionTranscript(all)
        : formatTranscript(
            recentSegments(all, this.deps.now?.() ?? Date.now(), action.context.seconds * 1000)
          )
    return this.start(
      { transcript, question: null, action, attachments },
      this.deps.settings().answer.length,
      source
    )
  }

  /** Re-answers entry `id` from the same transcript; null if the length can't step further. */
  regenerate(id: string, adjust?: RegenerateAdjust): string | null {
    const entry = this.entries.find((e) => e.id === id)
    const snapshot = this.snapshots.get(id)
    if (!entry || !snapshot) throw new Error('That answer is no longer in the history')
    if (adjust === 'expand') return this.expand(entry, snapshot)
    if (adjust === 'deeper') return this.deeper(entry, snapshot)
    if (adjust === 'shorter' && ACTIVE.has(entry.state)) {
      throw new Error('Wait for the answer to finish first.')
    }
    this.deps.cancel()
    if (adjust === 'shorter') {
      // A rewrite of the answer's own text: quick, so on the fast lane. The prompt keeps the
      // answer's length setting (the instruction sets the shape), so it stays cached.
      return this.start(
        { ...snapshot, deep: false, followUp: { kind: 'shorter', previous: entry.text } },
        entry.length,
        'shorter',
        { lane: 'fast', displayLength: 'short' }
      )
    }
    const length = adjust ? stepLength(entry.length, adjust) : entry.length
    if (!length) return null
    return this.start(
      { ...snapshot, deep: false, followUp: undefined },
      length,
      adjust ?? 'regenerate'
    )
  }

  /** Expand: more points streamed onto the end of the same answer (the top isn't regenerated). */
  private expand(entry: AnswerEntry, snapshot: Snapshot): string {
    if (ACTIVE.has(entry.state)) throw new Error('Wait for the answer to finish first.')
    if (!entry.text.trim()) throw new Error('There’s no answer to expand yet.')
    const lane = entry.lane ?? 'quality'
    this.latest[lane] = entry.id
    this.aborts.set(entry.id, new AbortController())
    this.setState(entry, 'thinking')
    const { codingMode, ...settings } = this.deps.settings()
    const coding = this.codingFor(snapshot, { ...settings, codingMode })
    void this.prepareAndConsume(
      entry,
      { ...snapshot, followUp: { kind: 'expand', previous: entry.text } },
      entry.length,
      settings,
      coding,
      { append: true }
    )
    return entry.id
  }

  /** Deeper: a quality-lane answer under this one, after the divider. */
  private deeper(entry: AnswerEntry, snapshot: Snapshot): string {
    // One stream per lane: a quality-lane answer still streaming would be cancelled.
    if (ACTIVE.has(entry.state) && (entry.lane ?? 'quality') === 'quality') {
      throw new Error('Wait for the answer to finish first.')
    }
    return this.start(
      { ...snapshot, deep: true, followUp: undefined, codingPart: undefined },
      'long',
      'deeper',
      {
        lane: 'quality',
        kind: 'deep',
        parentId: entry.id
      }
    )
  }

  /** Updates an answer's details (latency, kind, rating) and tells the overlay. */
  setMeta(
    id: string,
    meta: { latencyMs?: number; kind?: AnswerKind; rating?: 1 | -1 | undefined }
  ): AnswerEntry | null {
    const entry = this.entries.find((e) => e.id === id)
    if (!entry) return null
    Object.assign(entry, meta)
    this.deps.emit({ type: 'meta', id, ...meta })
    return { ...entry }
  }

  stop(): void {
    this.deps.cancel()
  }

  /** New session: cancel and forget every answer. */
  reset(): void {
    this.deps.cancel()
    this.entries = []
    this.snapshots.clear()
    this.usage.clear()
    this.aborts.clear()
    this.deps.emit({ type: 'reset' })
    this.updateBusy()
  }

  /**
   * The coding structure: for a question the classifier labels coding or system design, and
   * for screenshots (the model picks coding, debugging or system design from what's on screen);
   * not for quick actions such as Recap. Coding mode on also applies it, by keywords, to chat
   * messages and to Ctrl+Enter without a clear question. The language is Coding mode's.
   */
  private codingFor(snapshot: Snapshot, settings: PromptSettings): PromptInput['coding'] {
    const mode = settings.codingMode
    const language = mode?.language ?? 'python'
    if (snapshot.action?.screenshot) return { kind: 'auto', language }
    if (snapshot.action) return undefined
    const type = snapshot.questionType
    let kind: 'coding' | 'system-design' | null =
      type === 'coding' ? 'coding' : type === 'system_design' ? 'system-design' : null
    if (!kind && !type && mode?.enabled) {
      kind = detectCodingKind(
        snapshot.chat?.message ?? snapshot.question ?? lastThemLine(snapshot.transcript)
      )
    }
    if (!kind) return undefined
    return { kind, language, ...(snapshot.codingPart === 'approach' ? { part: 'approach' } : {}) }
  }

  private start(
    snapshot: Snapshot,
    length: AnswerLength,
    source: AnswerSource,
    options: {
      lane?: LlmLane
      kind?: AnswerKind
      parentId?: string | undefined
      /** The length shown on the answer, when it differs from the prompt's (Shorter). */
      displayLength?: AnswerLength
    } = {}
  ): string {
    const lane = options.lane ?? 'quality'
    const { codingMode, ...settings } = this.deps.settings()
    const coding = this.codingFor(snapshot, { ...settings, codingMode })
    // A pinned story goes with the next answer (not quick actions); a Deeper part under an
    // answer gets its parent's.
    if (snapshot.pinnedStory === undefined && !snapshot.action) {
      snapshot.pinnedStory = options.parentId
        ? (this.snapshots.get(options.parentId)?.pinnedStory ?? null)
        : (this.deps.pinnedStory?.() ?? null)
    }
    const entry: AnswerEntry = {
      id: this.deps.newId?.() ?? randomUUID(),
      question: snapshot.question,
      action: snapshot.action?.name,
      ...(snapshot.attachments?.length
        ? { attachments: snapshot.attachments.map((a) => ({ ...a.info })) }
        : {}),
      ...(coding ? { coding: coding.kind } : {}),
      text: '',
      state: 'thinking',
      length: options.displayLength ?? length,
      source,
      kind: options.kind ?? (source === 'deeper' ? 'deep' : 'answer'),
      lane,
      ...(options.parentId ? { parentId: options.parentId } : {}),
      createdAt: this.deps.now?.() ?? Date.now()
    }
    this.add(entry, snapshot)
    this.latest[lane] = entry.id
    this.aborts.set(entry.id, new AbortController())
    void this.prepareAndConsume(entry, snapshot, length, settings, coding)
    return entry.id
  }

  /** Adds an answer to the history (and the overlay). */
  private add(entry: AnswerEntry, snapshot: Snapshot): void {
    this.entries.push(entry)
    this.snapshots.set(entry.id, snapshot)
    while (this.entries.length > ANSWER_HISTORY_LIMIT) {
      const old = this.entries.shift()!
      this.snapshots.delete(old.id)
      this.usage.delete(old.id)
      this.aborts.delete(old.id)
    }
    this.deps.emit({ type: 'started', entry: { ...entry } })
    this.updateBusy()
  }

  /** Searches the documents (if available), builds the prompt, then streams. */
  private async prepareAndConsume(
    entry: AnswerEntry,
    snapshot: Snapshot,
    length: AnswerLength,
    settings: Omit<PromptSettings, 'codingMode'>,
    coding: PromptInput['coding'],
    options: { append?: boolean } = {}
  ): Promise<void> {
    let docs = snapshot.docs ?? settings.docs
    const query = snapshot.question ?? lastLines(snapshot.transcript, 3)
    // Follow-ups reuse the documents the answer used: no search, they stream at once.
    if (!snapshot.docs && this.deps.retrieve && query) {
      const found = await this.deps.retrieve(query).catch(() => null)
      if (found) docs = found
    }
    snapshot.docs = docs
    // A newer answer started on this lane meanwhile, or this one was cancelled or dropped: it
    // is superseded (and must not cancel that one).
    const lane = entry.lane ?? 'quality'
    const abort = this.aborts.get(entry.id)
    if (this.latest[lane] !== entry.id || !abort || abort.signal.aborted) {
      if (this.entries.includes(entry)) this.setState(entry, 'cancelled')
      return
    }
    const prompt = buildPrompt({
      ...settings,
      docs,
      // The session's settings stay in the cached prefix; a different length is an override.
      answer: settings.answer,
      lengthOverride: length,
      transcript: snapshot.transcript,
      alreadySaid: snapshot.alreadySaid,
      question: snapshot.question,
      questionType: snapshot.questionType,
      action: snapshot.action,
      chat: snapshot.chat,
      pinnedStory: snapshot.pinnedStory ?? undefined,
      coding,
      attachments: snapshot.attachments?.map((a) => ({
        kind: a.info.kind,
        name: a.info.name,
        text: a.text,
        truncated: a.info.truncated,
        pages: a.info.pages,
        screenshot: a.screenshot
      }))
    })
    if (snapshot.deep) {
      prompt.system += `

${DEEPER_INSTRUCTION}`
      prompt.maxTokens = Math.max(prompt.maxTokens, DEEPER_MAX_TOKENS)
    }
    // A follow-up: the answer so far as the assistant's turn, then what to do with it. The
    // system prompt (prefix and rest) is unchanged, so it's read from the provider's cache.
    const followUp = snapshot.followUp
    if (followUp) {
      const expand = followUp.kind === 'expand'
      prompt.messages = [
        ...prompt.messages,
        { role: 'assistant', content: followUp.previous },
        { role: 'user', content: expand ? EXPAND_INSTRUCTION : SHORTER_INSTRUCTION }
      ]
      prompt.maxTokens = expand ? EXPAND_MAX_TOKENS : SHORTER_MAX_TOKENS
    }
    await this.consume(entry, prompt, snapshot.attachments ?? [], abort.signal, options.append)
  }

  private async consume(
    entry: AnswerEntry,
    prompt: BuiltPrompt,
    attachments: Attachment[],
    signal: AbortSignal,
    append = false
  ): Promise<void> {
    let first = true
    const images = attachments.flatMap((a) => (a.image ? [a.image] : []))
    const documents = attachments.flatMap((a) =>
      a.pdf ? [{ name: a.info.name, data: a.pdf }] : []
    )
    try {
      // Starting the stream cancels the previous one on its lane synchronously.
      const stream = this.deps.stream({
        id: entry.id,
        lane: entry.lane ?? 'quality',
        signal,
        systemPrefix: prompt.systemPrefix,
        system: prompt.system,
        messages: prompt.messages,
        maxTokens: prompt.maxTokens,
        ...(images.length ? { images } : {}),
        ...(documents.length ? { documents } : {}),
        onUsage: (usage) => {
          // Expand adds to the answer: its tokens add to the answer's usage.
          const before = append ? this.usage.get(entry.id) : undefined
          this.usage.set(
            entry.id,
            before
              ? {
                  ...usage,
                  inputTokens: before.inputTokens + usage.inputTokens,
                  outputTokens: before.outputTokens + usage.outputTokens
                }
              : usage
          )
        }
      })
      for await (const chunk of stream) {
        if (!this.entries.includes(entry)) continue // discarded: drain quietly
        if (entry.state === 'thinking') this.setState(entry, 'streaming')
        // Expand: the new points start on a new paragraph after the answer.
        const text = append && first ? `\n\n${chunk.replace(/^\s+/, '')}` : chunk
        first = false
        entry.text += text
        this.deps.emit({ type: 'delta', id: entry.id, text })
      }
      this.setState(entry, 'done')
    } catch (error) {
      if (!this.entries.includes(entry)) return // discarded: nothing to show
      if (error instanceof LlmError && error.kind === 'aborted') {
        this.setState(entry, 'cancelled')
      } else {
        this.setState(entry, 'error', error instanceof Error ? error.message : String(error))
      }
    }
  }

  private setState(entry: AnswerEntry, state: AnswerState, error?: string): void {
    if (!this.entries.includes(entry)) return
    entry.state = state
    entry.error = error
    this.deps.emit({ type: 'state', id: entry.id, state, error })
    const pinned = this.snapshots.get(entry.id)?.pinnedStory
    if (state === 'done' && pinned && !entry.parentId) this.deps.onPinnedStoryUsed?.(pinned.id)
    this.updateBusy()
  }

  private updateBusy(): void {
    const busy = this.entries.some((e) => ACTIVE.has(e.state))
    if (busy === this.busy) return
    this.busy = busy
    this.deps.onBusyChange?.(busy)
  }
}
