/**
 * Spots questions asked by "Them" in the live transcript.
 *
 * Final "Them" segments are collected until Them has been silent for ~800 ms (any Them
 * activity, partial or final, restarts the wait), so a multi-sentence question ("We have
 * ten million users. How would you scale that?") is judged as one utterance.
 *
 *   Stage 1 (instant, free): heuristics: a question mark, wh-words, "can you", "tell me",
 *            "walk me through", Hindi "kya" / "batao" / "samjhaiye"... Each utterance comes
 *            out as question, statement or uncertain.
 *   Stage 2 (cheap LLM check): only for uncertain utterances. The provider's fast model
 *            answers {"isQuestion", "cleanedQuestion"} as JSON.
 *
 * Small talk ("How are you?", "Can you hear me?") is skipped unless turned off in Settings,
 * and a question already detected in the last few minutes isn't reported again.
 */
import type { DetectedQuestion } from '@shared/assist'
import type { TranscriptSegment, TranscriptUpdate } from '@shared/transcript'
import {
  classify,
  normalize,
  shouldAnswer,
  stripFillers,
  type Classification,
  type Stage2Check
} from './classifier'

// The classifier's API, where it used to live.
export {
  buildStage2Messages,
  classifyUtterance,
  isSmallTalk,
  normalize,
  parseStage2Response,
  splitSentences,
  STAGE2_MAX_TOKENS,
  STAGE2_SCHEMA,
  STAGE2_SYSTEM,
  stripFillers,
  type Stage1Result,
  type Stage1Verdict,
  type Stage2Check,
  type Stage2Result
} from './classifier'

export const SILENCE_MS = 800
/** An utterance still waiting for its question check after this long is dropped. */
export const STALE_UTTERANCE_MS = 15_000
/** Extra waits allowed while a Them segment is still mid-utterance (no final text yet). */
const MAX_PARTIAL_WAITS = 3
export const DUPLICATE_WINDOW_MS = 3 * 60_000
const DUPLICATE_SIMILARITY = 0.8
const CONTEXT_LINES = 4

// ---------------------------------------------------------------------------------------
// Detector
// ---------------------------------------------------------------------------------------

export interface QuestionDetectorOptions {
  /** Session language code ('en', 'hi', 'multi', ...). */
  language: string
  ignoreSmallTalk: boolean
  /** Quiet time before a turn counts as finished (turn sensitivity); default SILENCE_MS. */
  silenceMs?: number | undefined
}

export interface QuestionDetectorDeps {
  options(): QuestionDetectorOptions
  emit(question: DetectedQuestion): void
  /** Without it, uncertain utterances are dropped. */
  stage2?: Stage2Check | undefined
  now?(): number
  log?: { debug(m: string): void; warn(m: string): void }
}

function wordSet(text: string): Set<string> {
  return new Set(normalize(stripFillers(text)).split(' ').filter(Boolean))
}

function similarity(a: Set<string>, b: Set<string>): number {
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  const union = a.size + b.size - shared
  return union === 0 ? 1 : shared / union
}

export class QuestionDetector {
  private pending = new Map<string, string>()
  private openPartials = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private partialWaits = 0
  private recent: { words: Set<string>; at: number }[] = []
  private context: string[] = []
  private chain: Promise<void> = Promise.resolve()
  private generation = 0
  private abort = new AbortController()

  constructor(private readonly deps: QuestionDetectorDeps) {}

  /** Feed every transcript update (both speakers, partial and final). */
  onUpdate(update: TranscriptUpdate): void {
    if (update.type === 'reset') this.reset()
    else if (update.type === 'remove') {
      this.pending.delete(update.id)
      this.openPartials.delete(update.id)
    } else this.onSegment(update.segment)
  }

  onSegment(segment: TranscriptSegment): void {
    const text = segment.text.trim()
    if (segment.speaker === 'me') {
      if (segment.isFinal && text) this.addContext(`Me: ${text}`)
      return
    }
    // Any activity from Them means they're still talking: restart the silence wait.
    if (segment.isFinal) {
      this.openPartials.delete(segment.id)
      if (text) this.pending.set(segment.id, text)
    } else {
      this.openPartials.add(segment.id)
    }
    this.partialWaits = 0
    this.arm()
  }

  /**
   * The speech-to-text provider detected the end of Them's turn (Deepgram Flux): judge what
   * they said now instead of waiting out the silence timer.
   */
  endOfTurn(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = null
    this.openPartials.clear() // the turn is over: its final text has arrived
    this.onSilence()
  }

  /** Waits for the current processing (tests). */
  idle(): Promise<void> {
    return this.chain
  }

  /** New session: forget everything, ignore checks still running. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending.clear()
    this.openPartials.clear()
    this.recent = []
    this.context = []
    this.generation++
    this.abort.abort()
    this.abort = new AbortController()
  }

  dispose(): void {
    this.reset()
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.onSilence(), this.deps.options().silenceMs ?? SILENCE_MS)
  }

  private onSilence(): void {
    this.timer = null
    // A segment is still mid-utterance (its final text hasn't arrived): give it a moment.
    if (this.openPartials.size > 0 && this.partialWaits < MAX_PARTIAL_WAITS) {
      this.partialWaits++
      this.arm()
      return
    }
    this.openPartials.clear()
    const utterance = [...this.pending.values()].join(' ').trim()
    this.pending.clear()
    if (!utterance) return
    const context = this.context.slice(-CONTEXT_LINES)
    this.addContext(`Them: ${utterance}`)
    const generation = this.generation
    const queuedAt = Date.now()
    this.chain = this.chain
      .then(() => {
        // Checks run one at a time. When the LLM check is slow, skip what's gone stale (or
        // belongs to an old session) instead of building a backlog that fires minutes late.
        if (generation !== this.generation) return
        if (Date.now() - queuedAt > STALE_UTTERANCE_MS) {
          this.deps.log?.debug('Question check skipped: the utterance is stale')
          return
        }
        return this.process(utterance, context, generation)
      })
      .catch((error: unknown) => this.deps.log?.warn(`Question check failed: ${String(error)}`))
  }

  private addContext(line: string): void {
    this.context.push(line)
    if (this.context.length > CONTEXT_LINES * 2)
      this.context.splice(0, this.context.length - CONTEXT_LINES)
  }

  private async process(utterance: string, context: string[], generation: number): Promise<void> {
    const options = this.deps.options()
    let result: Classification
    try {
      result = await classify(utterance, {
        language: options.language,
        context,
        stage2: this.deps.stage2,
        signal: this.abort.signal
      })
    } catch (error) {
      if (generation === this.generation) {
        this.deps.log?.warn(
          `Question check (LLM) failed: ${error instanceof Error ? error.message : String(error)}`
        )
      }
      return
    }
    if (generation !== this.generation) return
    if (!shouldAnswer(result, options.ignoreSmallTalk)) {
      this.deps.log?.debug(
        result.isQuestion
          ? `Not answered (${result.type})`
          : `Not a question (${result.stage1}: ${result.reason})`
      )
      return
    }
    const question = result.cleanedQuestion
    const source: DetectedQuestion['source'] = result.source

    const now = this.deps.now?.() ?? Date.now()
    this.recent = this.recent.filter((r) => now - r.at < DUPLICATE_WINDOW_MS)
    const words = wordSet(question)
    if (this.recent.some((r) => similarity(r.words, words) >= DUPLICATE_SIMILARITY)) {
      this.deps.log?.debug('Duplicate question ignored')
      return
    }
    this.recent.push({ words, at: now })
    this.deps.emit({
      question,
      source,
      detectedAt: now,
      type: result.type,
      needsScreen: result.needsScreen
    })
  }
}
