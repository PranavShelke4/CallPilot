/**
 * The practice interview's state machine. The interviewer's line is spoken by the Practice page
 * (text-to-speech); when it's done (spoken()), the line goes into the transcript as "Them" and
 * the user answers. The user's turns come from speech-to-text; the answer is finished after a
 * short silence (or Done). Then the interviewer asks a follow-up or the next question, and after
 * the last one says goodbye and the practice finishes (the report opens).
 *
 * No Electron here: everything outside comes in through deps, so tests drive it directly.
 */
import { randomUUID } from 'node:crypto'
import {
  answerGraceMs,
  IDLE_PRACTICE,
  MAX_FOLLOW_UPS,
  type InterviewerKind,
  type PracticeState
} from '@shared/practice'
import type { ChatMsg, JsonOutput } from '../llm/types'
import {
  buildInterviewerMessages,
  CLOSING_LINE,
  INTERVIEWER_MAX_TOKENS,
  INTERVIEWER_SCHEMA,
  interviewerSystem,
  parseInterviewerReply,
  type InterviewContext
} from './interviewer'

export interface EngineDeps {
  complete(req: {
    system: string
    messages: ChatMsg[]
    maxTokens: number
    json: JsonOutput
    signal: AbortSignal
  }): Promise<string>
  /** Puts the interviewer's line into the session transcript ("Them"). */
  addInterviewerLine(text: string, start: number, end: number): void
  publish(state: PracticeState): void
  /** The goodbye was spoken: end the session (the report opens). */
  finished(): void
  now?(): number
  newId?(): string
}

/** Speech that starts this soon after the interviewer stops is still the speakers' echo. */
export const ECHO_MARGIN_MS = 250
/** ...unless it goes on this long after (the user answered straight away, in the same turn). */
export const ECHO_TAIL_MS = 1500

type NextKind = Exclude<InterviewerKind, 'closing'>

export class PracticeEngine {
  private state: PracticeState
  private readonly ctx: InterviewContext
  private followUps = 0
  /** The user's finished turns for the current question, and what's being said now. */
  private answer: string[] = []
  private partial = ''
  /** When the interviewer stopped speaking (answers before it are echo). */
  private listenFrom = 0
  private grace: ReturnType<typeof setTimeout> | null = null
  private request: AbortController | null = null
  private retryStep: (() => void) | null = null
  private stopped = false

  constructor(
    private readonly deps: EngineDeps,
    ctx: InterviewContext,
    init: { sessionId: string; title: string; questions: number; liveSuggestions: boolean }
  ) {
    this.ctx = ctx
    this.state = {
      ...IDLE_PRACTICE,
      status: 'thinking',
      mode: ctx.mode,
      sessionId: init.sessionId,
      title: init.title,
      questionTotal: init.questions,
      liveSuggestions: init.liveSuggestions
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  get snapshot(): PracticeState {
    return this.state
  }

  private set(patch: Partial<PracticeState>): void {
    this.state = { ...this.state, ...patch }
    this.deps.publish(this.state)
  }

  /** Opens the interview (greeting + question 1). */
  begin(): void {
    this.ask(['question'], true)
  }

  private ask(allowed: NextKind[], first = false): void {
    if (this.stopped) return
    const questionNumber = this.state.questionNumber + 1
    this.set({ status: 'thinking', error: null, heard: '' })
    this.request?.abort()
    const request = new AbortController()
    this.request = request
    this.retryStep = () => this.ask(allowed, first)
    this.deps
      .complete({
        system: interviewerSystem(this.ctx.mode),
        messages: buildInterviewerMessages(this.ctx, this.state.lines, {
          allowed,
          questionNumber,
          questionTotal: this.state.questionTotal,
          first
        }),
        maxTokens: INTERVIEWER_MAX_TOKENS,
        json: { name: 'interviewer_line', schema: INTERVIEWER_SCHEMA },
        signal: request.signal
      })
      .then((reply) => {
        if (this.stopped || request.signal.aborted) return
        const { kind, say } = parseInterviewerReply(reply, allowed)
        if (kind === 'followup') this.followUps++
        else this.followUps = 0
        this.say(say, kind, kind === 'question' ? questionNumber : this.state.questionNumber)
      })
      .catch((error: unknown) => {
        if (this.stopped || request.signal.aborted) return
        this.set({
          status: 'error',
          error: `The interviewer couldn’t continue: ${error instanceof Error ? error.message : String(error)}`
        })
      })
  }

  private say(text: string, kind: InterviewerKind, questionNumber: number): void {
    this.set({
      status: 'speaking',
      current: { id: this.deps.newId?.() ?? randomUUID(), text, kind },
      questionNumber,
      lines: [...this.state.lines, { role: 'interviewer', text }],
      heard: ''
    })
  }

  /** The Practice page finished saying line `id` (it started at `startedAt`). */
  spoken(id: string, startedAt: number): void {
    const current = this.state.current
    if (this.stopped || this.state.status !== 'speaking' || current?.id !== id) return
    const end = this.now()
    // A repeat isn't a new line in the transcript.
    if (!this.repeating) this.deps.addInterviewerLine(current.text, Math.min(startedAt, end), end)
    this.repeating = false
    if (current.kind === 'closing') {
      this.stopped = true
      this.deps.finished()
      return
    }
    this.answer = []
    this.partial = ''
    this.listenFrom = end
    this.set({ status: 'listening', heard: '' })
  }

  private repeating = false

  /** Says the current line again. */
  repeat(): void {
    const current = this.state.current
    if (!current || (this.state.status !== 'listening' && this.state.status !== 'speaking')) return
    this.clearGrace()
    this.repeating = true
    this.set({
      status: 'speaking',
      current: { ...current, id: this.deps.newId?.() ?? randomUUID() }
    })
  }

  /** The user is still talking (a partial line): the answer isn't over. */
  partialSpeech(text: string, start: number, end: number): void {
    if (this.state.status !== 'listening' || this.isEcho(start, end)) return
    this.clearGrace()
    this.partial = text.trim()
    this.set({ heard: this.heardText() })
  }

  /** One of the user's turns finished (speech-to-text end of turn). */
  turnEnded(text: string, start: number, end: number): void {
    if (this.state.status !== 'listening' || this.isEcho(start, end)) return
    const t = text.trim()
    this.partial = ''
    if (t) this.answer.push(t)
    this.set({ heard: this.heardText() })
    if (!this.answer.length) return
    this.clearGrace()
    this.grace = setTimeout(() => this.finishAnswer(), answerGraceMs(this.ctx.mode))
  }

  /** Speech from while the interviewer was talking: the speakers' echo, not an answer. */
  private isEcho(start: number, end: number): boolean {
    return start < this.listenFrom + ECHO_MARGIN_MS && end < this.listenFrom + ECHO_TAIL_MS
  }

  private heardText(): string {
    return [...this.answer, this.partial].filter(Boolean).join(' ')
  }

  private clearGrace(): void {
    if (this.grace) clearTimeout(this.grace)
    this.grace = null
  }

  /** Done answering (button), or the silence after the answer. */
  finishAnswer(): void {
    if (this.state.status !== 'listening') return
    this.clearGrace()
    const answer = this.heardText()
    this.answer = []
    this.partial = ''
    this.state = { ...this.state, lines: [...this.state.lines, { role: 'me', text: answer }] }
    this.next(answer)
  }

  /** Skips the current question (counts as not answered). */
  skip(): void {
    if (this.state.status !== 'listening') return
    this.answer = []
    this.partial = ''
    this.finishAnswer()
  }

  private next(answer: string): void {
    const s = this.state
    const followUp = !!answer && this.followUps < MAX_FOLLOW_UPS[this.ctx.mode]
    const moreQuestions = s.questionNumber < s.questionTotal
    if (!moreQuestions && !followUp) {
      this.retryStep = null
      this.say(CLOSING_LINE, 'closing', s.questionNumber)
      return
    }
    const allowed: NextKind[] = [
      ...(moreQuestions ? (['question'] as const) : []),
      ...(followUp ? (['followup'] as const) : [])
    ]
    this.ask(allowed)
  }

  /** After an error: try the last step again. */
  retry(): void {
    if (this.state.status === 'error') this.retryStep?.()
  }

  /** Stops everything (End practice, or the session ended). */
  stop(): void {
    this.stopped = true
    this.clearGrace()
    this.request?.abort()
  }
}
