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
  type AnswerSource,
  type AnswerState,
  type AssistEvent,
  type LengthAdjust
} from '@shared/assist'
import { ANSWER_LENGTHS, type AnswerLength } from '@shared/answers'
import type { TranscriptSegment } from '@shared/transcript'
import { buildPrompt, type BuiltPrompt, type PromptInput } from '../llm/promptBuilder'
import { LlmError, type ChatMsg } from '../llm/types'
import { detectQuestion, formatTranscript, recentSegments } from './context'

/** Everything the prompt needs besides the transcript and question. */
export type PromptSettings = Omit<PromptInput, 'transcript' | 'question'>

export interface AssistDeps {
  /** Streams an answer (LlmService.assist: starting one cancels the previous). */
  stream(req: { system: string; messages: ChatMsg[]; maxTokens: number }): AsyncIterable<string>
  cancel(): void
  transcript(): readonly TranscriptSegment[]
  settings(): PromptSettings
  emit(event: AssistEvent): void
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
}

const ACTIVE: ReadonlySet<AnswerState> = new Set(['thinking', 'streaming'])

/** One length step shorter or longer, or null at the end of the scale. */
export function stepLength(length: AnswerLength, adjust: LengthAdjust): AnswerLength | null {
  const index = ANSWER_LENGTHS.indexOf(length) + (adjust === 'shorter' ? -1 : 1)
  return ANSWER_LENGTHS[index] ?? null
}

export class AssistController {
  private entries: AnswerEntry[] = []
  private snapshots = new Map<string, Snapshot>()
  private busy = false

  constructor(private readonly deps: AssistDeps) {}

  history(): AnswerEntry[] {
    return this.entries.map((e) => ({ ...e }))
  }

  /**
   * Answers the current conversation. With `question` (typed, clicked or auto-answered),
   * that question is answered; otherwise the detected one or the transcript's latest.
   */
  run(
    options: {
      question?: string | undefined
      source?: 'ask' | 'detected' | 'auto' | undefined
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
        detectQuestion(segments, this.deps.settings().language)
    }
    const source: AnswerSource = typed ? (options.source ?? 'ask') : 'assist'
    return this.start(snapshot, this.deps.settings().answer.length, source)
  }

  /** Re-answers entry `id` from the same transcript; null if the length can't step further. */
  regenerate(id: string, adjust?: LengthAdjust): string | null {
    const entry = this.entries.find((e) => e.id === id)
    const snapshot = this.snapshots.get(id)
    if (!entry || !snapshot) throw new Error('That answer is no longer in the history')
    const length = adjust ? stepLength(entry.length, adjust) : entry.length
    if (!length) return null
    return this.start(snapshot, length, adjust ?? 'regenerate')
  }

  stop(): void {
    this.deps.cancel()
  }

  /** New session: cancel and forget every answer. */
  reset(): void {
    this.deps.cancel()
    this.entries = []
    this.snapshots.clear()
    this.deps.emit({ type: 'reset' })
    this.updateBusy()
  }

  private start(snapshot: Snapshot, length: AnswerLength, source: AnswerSource): string {
    const settings = this.deps.settings()
    const entry: AnswerEntry = {
      id: this.deps.newId?.() ?? randomUUID(),
      question: snapshot.question,
      text: '',
      state: 'thinking',
      length,
      source,
      createdAt: this.deps.now?.() ?? Date.now()
    }
    this.entries.push(entry)
    this.snapshots.set(entry.id, snapshot)
    while (this.entries.length > ANSWER_HISTORY_LIMIT) {
      const old = this.entries.shift()!
      this.snapshots.delete(old.id)
    }
    this.deps.emit({ type: 'started', entry: { ...entry } })
    this.updateBusy()

    const prompt = buildPrompt({
      ...settings,
      answer: { ...settings.answer, length },
      transcript: snapshot.transcript,
      question: snapshot.question
    })
    void this.consume(entry, prompt)
    return entry.id
  }

  private async consume(entry: AnswerEntry, prompt: BuiltPrompt): Promise<void> {
    try {
      // Starting the stream cancels the previous answer synchronously.
      const stream = this.deps.stream({
        system: prompt.system,
        messages: prompt.messages,
        maxTokens: prompt.maxTokens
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
