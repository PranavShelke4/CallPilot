/**
 * The speed pipeline (SPEC B5, steps 1–3): answers Them's question as the turn ends, starting
 * before it is confirmed.
 *
 * eagerEndOfTurn (Them)
 *   1. Instant question classifier (heuristics only). Not a question → ignore.
 *   2. Answer bank. A match ≥ the threshold → the bank answer shows at once ("Bank"); done.
 *   3. Otherwise a fast-lane stream starts as a draft ("Draft", shown dimmed).
 * turnResumed
 *   The draft is aborted and taken off screen; the previous answer stays visible.
 * endOfTurn
 *   - A draft whose question is about the same as the final one (normalised edit distance
 *     < 0.15) is promoted to the answer and keeps streaming.
 *   - Otherwise the draft is dropped, the bank checked again, and a fresh fast-lane answer starts.
 *   - Coding / system design questions, or depth Expert: a quality-lane answer also streams,
 *     under a "Deeper" divider.
 *
 * Guarantees: at most one live stream per lane; a new question cancels the old one's streams
 * (their text so far stays on screen); with Auto Answer off nothing streams, and the question
 * only shows as an "Answer this →" chip.
 *
 * The pipeline only decides; it acts through an AnswerSink (the answer controller in the app,
 * a recorder in tests), so scripted event sequences can be replayed deterministically.
 */
import type { LlmLane } from '@shared/llmModels'
import type { TurnEvent } from '@shared/transcript'
import type { QuestionType } from '@shared/questionType'
import { classifyStage1, shouldAnswer } from '../assist/classifier'
import { normalizedEditDistance } from './editDistance'
import type { LatencyJson } from './timeline'

/** A draft is promoted when the final question is at least this close to the draft's. */
export const PROMOTE_MAX_DISTANCE = 0.15
/** A detected question this close to one the pipeline handled is the same question. */
export const SAME_QUESTION_DISTANCE = 0.3
/** How long a handled question stays "handled" for the question detector. */
export const HANDLED_TTL_MS = 30_000

export interface BankHit {
  /** The bank's question that matched. */
  question: string
  answer: string
  /** Similarity, 0..1. */
  score: number
}

/** The prep pack's answer bank (Prompt 24). Local embeddings: fast enough to await inline. */
export interface AnswerBank {
  match(question: string): BankHit | null | Promise<BankHit | null>
}

/** No bank yet (the prep pack hasn't written one): never matches. */
export const EMPTY_BANK: AnswerBank = { match: () => null }

/** What the pipeline does to the overlay's answers. */
export interface AnswerSink {
  /** Shows a prepared answer at once; returns its id. */
  showBank(question: string, hit: BankHit): string
  /** Streams an answer on a lane (cancelling that lane's previous stream); returns its id. */
  startAnswer(options: {
    question: string
    lane: LlmLane
    kind: 'draft' | 'answer' | 'deep'
    parentId?: string | undefined
    /** The classifier's label (the prompt states it). */
    questionType?: QuestionType | undefined
  }): string
  /** The draft becomes the answer (keeps streaming), with the final question. */
  promote(id: string, question: string): void
  /** Cancels and removes an answer from the screen. */
  discard(id: string): void
  /** Cancels an answer; its text so far stays. */
  abort(id: string): void
  /** Still thinking or streaming. */
  isLive(id: string): boolean
  /** Auto Answer off: offer the question as an "Answer this →" chip. */
  offerQuestion(question: string): void
}

export interface Classification {
  isQuestion: boolean
  /** The question, cleaned (filler words dropped, every part of a multi-part question). */
  question: string
  type?: QuestionType | undefined
}

export interface PipelineSettings {
  autoAnswer: boolean
  /** Bank similarity needed to use a prepared answer (0..1). */
  bankThreshold: number
  /** Depth Expert: every question also gets a Deeper answer. */
  expert: boolean
}

export interface AnswerPipelineDeps {
  sink: AnswerSink
  bank?: AnswerBank | undefined
  /** The instant (heuristic) question classifier. */
  classify(text: string): Classification
  /** Coding or system design question (gets a Deeper answer). */
  isCoding(question: string, type?: QuestionType): boolean
  settings(): PipelineSettings
  /**
   * The answer's turn timings (latency_json): speech_end, eager_eot, eot, bank_ms. speech_end
   * and eot from the final end of turn replace the eager ones.
   */
  timing?(id: string, values: Partial<LatencyJson>): void
  /**
   * Auto Answer's rate limit: whether a new automatic answer may start now (taking the slot).
   * One per turn: a draft promoted at the end of the turn doesn't ask again.
   */
  allowAuto?(): boolean
  now?: () => number
  log?: { info(m: string): void } | undefined
}

/**
 * The instant classifier (stage 1 of src/main/assist/classifier.ts, heuristics only). Uncertain
 * utterances are not answered here; the question detector's LLM check still sees them. Small
 * talk is not answered when the setting says so.
 */
export function instantClassifier(options: () => { language: string; ignoreSmallTalk: boolean }) {
  return (text: string): Classification => {
    const { language, ignoreSmallTalk } = options()
    const result = classifyStage1(text, { language })
    return {
      isQuestion: result.stage1 === 'question' && shouldAnswer(result, ignoreSmallTalk),
      question: result.cleanedQuestion,
      type: result.type
    }
  }
}

interface TurnState {
  turnIndex: number
  /** The draft (fast lane) and the question it was started on. */
  draft: { id: string; question: string } | null
  /** A bank answer shown for this turn, and its question. */
  bank: { id: string; question: string } | null
  /** Bumped by every event of the turn: async work from an older event stops. */
  version: number
  /** When the eager end of turn arrived, and the speech end it reported. */
  eagerAt: number | null
  eagerSpeechEnd: number | null
  /** This turn took an Auto Answer slot (the rate limit). */
  charged: boolean
}

export class AnswerPipeline {
  private turn: TurnState | null = null
  /** The live stream on each lane (from any turn). */
  private live: Record<LlmLane, string | null> = { fast: null, quality: null }
  private handled: { question: string; at: number }[] = []
  private pending: Promise<void> = Promise.resolve()

  constructor(private readonly deps: AnswerPipelineDeps) {}

  /** Feed every turn event; only Them's turns are answered. */
  handle(event: TurnEvent): void {
    if (event.speaker !== 'them') return
    switch (event.type) {
      case 'eager': {
        const at = this.now()
        this.run(() => this.onEager(event.turnIndex, event.text, at, event.speechEndAt))
        break
      }
      case 'resumed':
        // Queued like the others: an eager step still awaiting the bank must finish first, so
        // the draft it starts is the one dropped here.
        this.run(async () => this.onResumed(event.turnIndex))
        break
      case 'end': {
        const timing = { speech_end: event.speechEndAt, eot: event.eotReceivedAt ?? this.now() }
        this.run(() => this.onEnd(event.turnIndex, event.text, timing))
        break
      }
      case 'start':
        break
    }
  }

  /** Resolves when the work started by earlier events has finished (tests). */
  idle(): Promise<void> {
    return this.pending
  }

  /**
   * Whether the pipeline already answered (or offered) this question, so the question
   * detector shouldn't answer it again.
   */
  handledQuestion(question: string): boolean {
    const now = this.now()
    this.handled = this.handled.filter((h) => now - h.at <= HANDLED_TTL_MS)
    return this.handled.some(
      (h) => normalizedEditDistance(h.question, question) < SAME_QUESTION_DISTANCE
    )
  }

  /** New session: forget the turn (the answers themselves are reset by the controller). */
  reset(): void {
    this.turn = null
    this.live = { fast: null, quality: null }
    this.handled = []
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private run(task: () => Promise<void>): void {
    this.pending = this.pending.then(task).catch((error: unknown) => {
      this.deps.log?.info(
        `Speed pipeline: ${error instanceof Error ? error.message : String(error)}`
      )
    })
  }

  /** The state for this turn; a new turn means a new question, which cancels the old one. */
  private turnFor(turnIndex: number): TurnState {
    if (this.turn?.turnIndex === turnIndex) {
      this.turn.version++
      return this.turn
    }
    for (const lane of ['fast', 'quality'] as const) {
      const id = this.live[lane]
      if (id && this.deps.sink.isLive(id)) this.deps.sink.abort(id)
      this.live[lane] = null
    }
    this.turn = {
      turnIndex,
      draft: null,
      bank: null,
      version: 0,
      eagerAt: null,
      eagerSpeechEnd: null,
      charged: false
    }
    return this.turn
  }

  /** Starts a stream on a lane, cancelling what that lane was streaming. */
  private stream(
    question: string,
    lane: LlmLane,
    kind: 'draft' | 'answer' | 'deep',
    parentId?: string,
    questionType?: QuestionType
  ): string {
    const previous = this.live[lane]
    if (previous && this.deps.sink.isLive(previous)) this.deps.sink.abort(previous)
    const id = this.deps.sink.startAnswer({
      question,
      lane,
      kind,
      parentId,
      ...(questionType ? { questionType } : {})
    })
    this.live[lane] = id
    return id
  }

  private dropDraft(turn: TurnState): void {
    if (!turn.draft) return
    this.deps.sink.discard(turn.draft.id)
    if (this.live.fast === turn.draft.id) this.live.fast = null
    turn.draft = null
  }

  private dropBank(turn: TurnState): void {
    if (!turn.bank) return
    this.deps.sink.discard(turn.bank.id)
    turn.bank = null
  }

  /** The bank answer for this question, if one matches well enough, and the lookup's time. */
  private async bankHit(question: string): Promise<{ hit: BankHit | null; ms: number }> {
    const started = this.now()
    const hit = await (this.deps.bank ?? EMPTY_BANK).match(question)
    const ms = this.now() - started
    return { hit: hit && hit.score >= this.deps.settings().bankThreshold ? hit : null, ms }
  }

  private timing(id: string, values: Partial<LatencyJson>): void {
    this.deps.timing?.(id, values)
  }

  /** Takes the turn's Auto Answer slot, if it hasn't one: false when rate-limited. */
  private charge(turn: TurnState): boolean {
    if (turn.charged) return true
    if (this.deps.allowAuto && !this.deps.allowAuto()) return false
    turn.charged = true
    return true
  }

  /**
   * A question the question detector found that no turn event answered (its LLM check, or a
   * provider without turn detection): with Auto Answer on, the same pipeline answers it (bank,
   * fast lane, Deeper for coding or Expert). Returns false when it isn't answered (Auto Answer
   * off or rate-limited): the caller's "Answer this" chip stays.
   */
  answerDetected(question: string, type?: QuestionType): Promise<boolean> {
    let answered = false
    this.run(async () => {
      const settings = this.deps.settings()
      this.handled.push({ question, at: this.now() })
      if (!settings.autoAnswer) return
      if (this.deps.allowAuto && !this.deps.allowAuto()) {
        this.deps.log?.info('Auto Answer skipped: rate limit')
        return
      }
      // Not tied to a turn: whatever the pipeline was doing for the last turn stops.
      if (this.turn) {
        this.dropDraft(this.turn)
        this.dropBank(this.turn)
        this.turn = null
      }
      answered = true
      const { hit, ms } = await this.bankHit(question)
      if (hit) {
        this.timing(this.deps.sink.showBank(question, hit), { bank_ms: ms })
        return
      }
      const answerId = this.stream(question, 'fast', 'answer', undefined, type)
      this.timing(answerId, { bank_ms: ms })
      if (settings.expert || this.deps.isCoding(question, type)) {
        this.stream(question, 'quality', 'deep', answerId, type)
      }
    })
    return this.pending.then(() => answered)
  }

  private async onEager(
    turnIndex: number,
    text: string,
    at: number,
    speechEnd: number | null
  ): Promise<void> {
    const turn = this.turnFor(turnIndex)
    turn.eagerAt = at
    turn.eagerSpeechEnd = speechEnd
    const version = turn.version
    const { isQuestion, question, type } = this.deps.classify(text)
    if (!isQuestion || !this.deps.settings().autoAnswer) return
    // Already drafting (or answered from the bank) for about this question: keep it.
    const current = turn.draft ?? turn.bank
    if (current && normalizedEditDistance(current.question, question) < PROMOTE_MAX_DISTANCE) return
    this.dropDraft(turn)
    this.dropBank(turn)
    if (!this.charge(turn)) return // rate-limited: the end of turn offers it as a chip

    const { hit, ms } = await this.bankHit(question)
    if (turn !== this.turn || turn.version !== version) return // the turn moved on meanwhile
    const id = hit
      ? this.deps.sink.showBank(question, hit)
      : this.stream(question, 'fast', 'draft', undefined, type)
    // Tentative: the end of turn brings the final speech end.
    this.timing(id, { eager_eot: at, speech_end: speechEnd, bank_ms: ms })
    if (hit) turn.bank = { id, question }
    else turn.draft = { id, question }
  }

  private onResumed(turnIndex: number): void {
    const turn = this.turn
    if (!turn || turn.turnIndex !== turnIndex) return
    turn.version++
    // Them kept talking: the speculative answer goes; the previous answer stays visible.
    this.dropDraft(turn)
    this.dropBank(turn)
  }

  private async onEnd(
    turnIndex: number,
    text: string,
    timing: { speech_end: number | null; eot: number }
  ): Promise<void> {
    const turn = this.turnFor(turnIndex)
    const turnTiming = { ...timing, eager_eot: turn.eagerAt }
    const version = turn.version
    const { isQuestion, question, type } = this.deps.classify(text)
    if (!isQuestion) {
      this.dropDraft(turn)
      this.dropBank(turn)
      return
    }
    const settings = this.deps.settings()
    this.handled.push({ question, at: this.now() })
    if (!settings.autoAnswer || !this.charge(turn)) {
      if (settings.autoAnswer) this.deps.log?.info('Auto Answer skipped: rate limit')
      this.dropDraft(turn)
      this.dropBank(turn)
      this.deps.sink.offerQuestion(question)
      return
    }

    // The bank answer from the eager turn still fits: done.
    if (turn.bank && normalizedEditDistance(turn.bank.question, question) < PROMOTE_MAX_DISTANCE) {
      this.timing(turn.bank.id, turnTiming)
      return
    }
    let answerId: string
    const draft = turn.draft
    if (
      draft &&
      this.deps.sink.isLive(draft.id) &&
      normalizedEditDistance(draft.question, question) < PROMOTE_MAX_DISTANCE
    ) {
      this.deps.sink.promote(draft.id, question) // keeps streaming, no restart
      turn.draft = null
      answerId = draft.id
      this.timing(answerId, turnTiming)
    } else {
      this.dropDraft(turn)
      this.dropBank(turn)
      const { hit, ms } = await this.bankHit(question)
      if (turn !== this.turn || turn.version !== version) return
      if (hit) {
        turn.bank = { id: this.deps.sink.showBank(question, hit), question }
        this.timing(turn.bank.id, { ...turnTiming, bank_ms: ms })
        return
      }
      answerId = this.stream(question, 'fast', 'answer', undefined, type)
      this.timing(answerId, { ...turnTiming, bank_ms: ms })
    }
    if (settings.expert || this.deps.isCoding(question, type)) {
      this.timing(this.stream(question, 'quality', 'deep', answerId, type), turnTiming)
    }
  }
}
