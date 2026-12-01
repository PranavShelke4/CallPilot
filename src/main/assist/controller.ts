/**
 * Answers for the overlay's Answer tab.
 *
 * run()        snapshots the last ~60 s of transcript and the detected (or typed) question,
 *              builds the prompt and streams the answer
 * regenerate() re-answers from the same snapshot, optionally one length step shorter/longer
 * stop()       cancels the answer in progress (its partial text is kept)
 *
 * Every answer is a new history entry. Starting one cancels the one still running (the LLM
 * service does that), which then ends as 'cancelled'.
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
import { detectQuestion, formatTranscript, recentSegments, sessionTranscript } from './context'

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
    /** Session-static, byte-stable start of the system prompt (provider prompt cache). */
    systemPrefix: string
    system: string
    messages: ChatMsg[]
    maxTokens: number
    images?: Buffer[]
    documents?: PdfDocument[]
    onUsage?: (usage: AnswerUsage) => void
  }): AsyncIterable<string>
  cancel(): void
  transcript(): readonly TranscriptSegment[]
  settings(): PromptSettings
  emit(event: AssistEvent): void
  /**
   * Document search: the most relevant document chunks for a query, or null when it can't
   * run (then the documents from settings() are used as they are).
   */
  retrieve?(query: string): Promise<DocSnippet[] | null>
  /** The question detector's latest question, if recent enough to answer. */
  detectedQuestion?(): string | null
  /** Called when an answer starts or the last running one ends. */
  onBusyChange?(busy: boolean): void
  now?(): number
  newId?(): string
}

interface Snapshot {
  transcript: string
  question: string | null
  action?: ActionTemplate | undefined
  /** Screenshots and files sent with it (kept so Regenerate sends them again). */
  attachments?: Attachment[] | undefined
  /** Deeper: more detail, trade-offs and an example. */
  deep?: boolean | undefined
}

/** Added to the system prompt for Deeper. */
export const DEEPER_INSTRUCTION =
  'Go deeper than a normal answer: add the specifics behind each point, the trade-offs, and one concrete example or number. Keep it speakable and well structured.'
export const DEEPER_MAX_TOKENS = 2500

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
  /** The answer started last; an older one still searching documents must not start. */
  private latestId: string | null = null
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
    const now = this.deps.now?.() ?? Date.now()
    const segments = recentSegments(this.deps.transcript(), now, ASSIST_WINDOW_SECONDS * 1000)
    const typed = options.question?.trim()
    const snapshot: Snapshot = {
      transcript: formatTranscript(segments),
      question:
        typed ||
        this.deps.detectedQuestion?.() ||
        detectQuestion(segments, this.deps.settings().language),
      attachments: options.attachments
    }
    const source: AnswerSource = typed ? (options.source ?? 'ask') : 'assist'
    return this.start(snapshot, this.deps.settings().answer.length, source)
  }

  /** Runs a quick action on the transcript it needs (recent minutes or the whole session). */
  runAction(
    action: ActionTemplate,
    attachments?: Attachment[],
    source: 'action' | 'screenshot' = 'action'
  ): string {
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
    if (adjust === 'deeper') return this.start({ ...snapshot, deep: true }, 'long', 'deeper')
    const length = adjust ? stepLength(entry.length, adjust) : entry.length
    if (!length) return null
    return this.start({ ...snapshot, deep: false }, length, adjust ?? 'regenerate')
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
    this.deps.emit({ type: 'reset' })
    this.updateBusy()
  }

  /**
   * Coding mode applies to questions (typed, detected, Ctrl+Enter) that look like coding or
   * system design, and to screenshots (the model picks from what's on screen); not to quick
   * actions such as Recap.
   */
  private codingFor(snapshot: Snapshot, settings: PromptSettings): PromptInput['coding'] {
    const mode = settings.codingMode
    if (!mode?.enabled) return undefined
    if (snapshot.action?.screenshot) return { kind: 'auto', language: mode.language }
    if (snapshot.action) return undefined
    const kind = detectCodingKind(snapshot.question ?? lastThemLine(snapshot.transcript))
    return kind ? { kind, language: mode.language } : undefined
  }

  private start(snapshot: Snapshot, length: AnswerLength, source: AnswerSource): string {
    const { codingMode, ...settings } = this.deps.settings()
    const coding = this.codingFor(snapshot, { ...settings, codingMode })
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
      length,
      source,
      kind: source === 'deeper' ? 'deep' : 'answer',
      createdAt: this.deps.now?.() ?? Date.now()
    }
    this.entries.push(entry)
    this.snapshots.set(entry.id, snapshot)
    while (this.entries.length > ANSWER_HISTORY_LIMIT) {
      const old = this.entries.shift()!
      this.snapshots.delete(old.id)
      this.usage.delete(old.id)
    }
    this.deps.emit({ type: 'started', entry: { ...entry } })
    this.updateBusy()
    this.latestId = entry.id
    void this.prepareAndConsume(entry, snapshot, length, settings, coding)
    return entry.id
  }

  /** Searches the documents (if available), builds the prompt, then streams. */
  private async prepareAndConsume(
    entry: AnswerEntry,
    snapshot: Snapshot,
    length: AnswerLength,
    settings: Omit<PromptSettings, 'codingMode'>,
    coding: PromptInput['coding']
  ): Promise<void> {
    let docs = settings.docs
    const query = snapshot.question ?? lastLines(snapshot.transcript, 3)
    if (this.deps.retrieve && query) {
      const found = await this.deps.retrieve(query).catch(() => null)
      if (found) docs = found
    }
    // A newer answer started meanwhile: this one is superseded (and must not cancel that one).
    if (this.latestId !== entry.id) {
      this.setState(entry, 'cancelled')
      return
    }
    const prompt = buildPrompt({
      ...settings,
      docs,
      answer: { ...settings.answer, length },
      transcript: snapshot.transcript,
      question: snapshot.question,
      action: snapshot.action,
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
    await this.consume(entry, prompt, snapshot.attachments ?? [])
  }

  private async consume(
    entry: AnswerEntry,
    prompt: BuiltPrompt,
    attachments: Attachment[]
  ): Promise<void> {
    const images = attachments.flatMap((a) => (a.image ? [a.image] : []))
    const documents = attachments.flatMap((a) =>
      a.pdf ? [{ name: a.info.name, data: a.pdf }] : []
    )
    try {
      // Starting the stream cancels the previous answer synchronously.
      const stream = this.deps.stream({
        id: entry.id,
        systemPrefix: prompt.systemPrefix,
        system: prompt.system,
        messages: prompt.messages,
        maxTokens: prompt.maxTokens,
        ...(images.length ? { images } : {}),
        ...(documents.length ? { documents } : {}),
        onUsage: (usage) => {
          this.usage.set(entry.id, usage)
        }
      })
      for await (const chunk of stream) {
        if (entry.state === 'thinking') this.setState(entry, 'streaming')
        entry.text += chunk
        this.deps.emit({ type: 'delta', id: entry.id, text: chunk })
      }
      this.setState(entry, 'done')
    } catch (error) {
      if (error instanceof LlmError && error.kind === 'aborted') {
        this.setState(entry, 'cancelled')
      } else {
        this.setState(entry, 'error', error instanceof Error ? error.message : String(error))
      }
    }
  }

  private setState(entry: AnswerEntry, state: AnswerState, error?: string): void {
    entry.state = state
    entry.error = error
    this.deps.emit({ type: 'state', id: entry.id, state, error })
    this.updateBusy()
  }

  private updateBusy(): void {
    const busy = this.entries.some((e) => ACTIVE.has(e.state))
    if (busy === this.busy) return
    this.busy = busy
    this.deps.onBusyChange?.(busy)
  }
}
