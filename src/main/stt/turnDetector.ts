/**
 * TurnDetector: start / eager end / resumed / end-of-turn events for speech-to-text providers
 * that have no turn detection of their own (Nova-3, AssemblyAI, Speechmatics, OpenAI), so the
 * rest of the app sees the same events as with Deepgram Flux.
 *
 * It sits between one source's provider and the TurnManager. Partials and finals pass through
 * (finals with endOfUtterance cleared: the detector decides where a turn ends), and it watches
 * the audio frames (voiced or not, from the voice gate's RMS threshold) to time the silence:
 *
 *   eager end   silence >= eagerMs (350 ms by default) and the turn has text
 *   end         silence >= endMs (700 ms) and the provider's final text is in; if a partial is
 *               still unconfirmed, up to finalGraceMs longer, then the interim text is used
 *   resumed     after an eager end, new words arrive or the voice comes back (>= 120 ms)
 *
 * The silence needed is scaled by how finished the text looks:
 *   - a question shape ("how would you…?", "can you…?", "…, right?", Hindi "kaise"/"batao") with
 *     end punctuation: x0.6
 *   - end punctuation (. ? ! ।), or the provider's own end-of-utterance: x0.75
 *   - a trailing comma or connective ("and", "because", "the", "um"…): x1.6
 *
 * Results that arrive after a turn was ended on its interim text, for audio that started before
 * that end, are dropped (the turn already has those words).
 */
import type { TurnTimings } from '@shared/stt'
import { TURN_DETECTOR_DEFAULTS } from '@shared/stt'
import type { SttEvents, SttFinal, SttPartial } from './types'

/** Voiced frames in a row (40 ms each) that count as the speaker continuing. */
const RESUME_FRAMES = 3
/** How long a late result for an ended turn's audio is watched for. */
const LATE_RESULT_MS = 3000
/** Slack when matching a late result to an ended turn's audio (ms). */
const LATE_SLACK_MS = 200

export const FACTOR = { question: 0.6, complete: 0.75, incomplete: 1.6 } as const

const TERMINAL = /[.?!।]["')\]]*$/
const TRAILING = /(?:[,;:–—-]|\.\.\.|…)$/
const CONNECTIVES = new Set([
  'and',
  'but',
  'or',
  'so',
  'because',
  'cause',
  'if',
  'then',
  'that',
  'which',
  'who',
  'the',
  'a',
  'an',
  'to',
  'of',
  'for',
  'with',
  'in',
  'on',
  'at',
  'my',
  'your',
  'our',
  'is',
  'are',
  'was',
  'um',
  'uh',
  'er',
  'like',
  'aur', // Hindi "and"
  'ki',
  'ke',
  'ka',
  'toh'
])
const QUESTION_START =
  /^(?:(?:so|okay|ok|and|now|alright|well|um|uh)[,\s]+)*(?:what|why|how|when|where|who|whom|which|whose|can|could|would|will|do|does|did|is|are|was|were|have|has|had|should|shall|may|might|tell me|walk me|explain|describe|kya|kaise|kyun|kyon|kab|kahan|kaun|batao|bataiye|samjhao|samjhaiye)\b/i
/** Hindi question words sit mid-sentence (SOV): "aapne yeh kaise kiya". */
const HINDI_QUESTION_WORD = /\b(?:kya|kaise|kyun|kyon|kab|kahan|kaun|kitna|kitne|kitni|kis)\b/i
const QUESTION_TAG =
  /(?:,\s*)?(?:right|correct|isn't it|aren't you|don't you|no|yeah|na|hai na)\s*\?*$/i

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)

/** The question-shape heuristic: does this read like a question being asked? */
export function isQuestionShaped(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (/\?["')\]]*$/.test(t)) return true
  // The last sentence, e.g. "We have ten million users. How would you scale it."
  const last = t.split(/(?<=[.!?।])\s+/).at(-1) ?? t
  return QUESTION_START.test(last) || QUESTION_TAG.test(last) || HINDI_QUESTION_WORD.test(last)
}

/** How much of the base silence this text needs before its turn ends (lower = sooner). */
export function silenceFactor(text: string, providerEndOfUtterance: boolean): number {
  const t = text.trim()
  if (!t) return 1
  const last = words(t).at(-1) ?? ''
  if (TRAILING.test(t) || (!TERMINAL.test(t) && CONNECTIVES.has(last))) {
    // Sounds unfinished; the provider's end of utterance softens that a little.
    return providerEndOfUtterance ? 1.2 : FACTOR.incomplete
  }
  if (TERMINAL.test(t)) return isQuestionShaped(t) ? FACTOR.question : FACTOR.complete
  return providerEndOfUtterance ? FACTOR.complete : 1
}

type Emit = <E extends keyof SttEvents>(event: E, payload: SttEvents[E]) => void

export class TurnDetector {
  private inTurn = false
  private turnIndex = 0
  private turnStart = 0
  private committed = ''
  private partial = ''
  /** A partial whose final hasn't arrived yet. */
  private pendingPartial = false
  /** The provider marked an end of utterance since the voice last stopped. */
  private providerEou = false
  private eagerText: string | null = null
  private lastVoiceAt = 0
  private voicedRun = 0
  private late: { speechEnd: number; until: number } | null = null

  constructor(
    private readonly emit: Emit,
    private timings: TurnTimings = TURN_DETECTOR_DEFAULTS,
    private readonly now: () => number = Date.now
  ) {}

  setTimings(timings: TurnTimings): void {
    this.timings = timings
  }

  get turnOpen(): boolean {
    return this.inTurn
  }

  private text(): string {
    return [this.committed, this.partial].filter(Boolean).join(' ').trim()
  }

  /** A result for audio that started before the last turn was ended on its interim text. */
  private isLate(start: number): boolean {
    if (!this.late) return false
    if (this.now() > this.late.until) {
      this.late = null
      return false
    }
    return start <= this.late.speechEnd + LATE_SLACK_MS
  }

  private startTurn(start: number): void {
    this.inTurn = true
    this.turnStart = start
    // A turn's text appears after its first words were spoken, so the voice was just there.
    this.lastVoiceAt = Math.max(this.lastVoiceAt, start)
    this.emit('startOfTurn', { turnIndex: this.turnIndex, start })
  }

  /** After an eager end: new words mean the speaker went on. */
  private checkResumedByText(): void {
    if (this.eagerText === null) return
    if (words(this.text()).length > words(this.eagerText).length) this.resume()
  }

  private resume(): void {
    if (this.eagerText === null) return
    this.eagerText = null
    this.emit('turnResumed', { turnIndex: this.turnIndex })
  }

  handlePartial(p: SttPartial): void {
    if (!p.text || this.isLate(p.start)) return
    if (!this.inTurn) this.startTurn(p.start)
    this.partial = p.text
    this.pendingPartial = true
    this.emit('partial', p)
    this.checkResumedByText()
  }

  handleFinal(f: SttFinal): void {
    if (this.isLate(f.start)) return
    if (f.text) {
      if (!this.inTurn) this.startTurn(f.start)
      this.committed = [this.committed, f.text].filter(Boolean).join(' ')
      this.partial = ''
      this.pendingPartial = false
      // The detector decides where turns end, not the provider.
      this.emit('final', { ...f, endOfUtterance: false })
      this.checkResumedByText()
    }
    if (f.endOfUtterance && this.inTurn) this.providerEou = true
  }

  /** Every audio frame of this source: `at` is when the frame ended (wall clock, ms). */
  handleFrame(voiced: boolean, at: number): void {
    if (voiced) {
      this.voicedRun++
      this.lastVoiceAt = at
      this.providerEou = false
      if (this.voicedRun >= RESUME_FRAMES) this.resume()
      return
    }
    this.voicedRun = 0
    if (!this.inTurn) return
    const text = this.text()
    if (!text) return
    const silence = at - this.lastVoiceAt
    const factor = silenceFactor(text, this.providerEou)
    const { eagerMs, endMs, finalGraceMs } = this.timings

    if (this.eagerText === null && silence >= eagerMs * factor) {
      this.eagerText = text
      this.emit('eagerEndOfTurn', {
        turnIndex: this.turnIndex,
        transcript: text,
        start: this.turnStart,
        speechEnd: this.lastVoiceAt
      })
    }
    const end = endMs * factor
    if (silence >= end && (!this.pendingPartial || silence >= end + finalGraceMs)) {
      this.endTurn('silence')
    }
  }

  /** Ends the open turn now (silence reached, or the stream is stopping). */
  endTurn(trigger: string): void {
    if (!this.inTurn) return
    const text = this.text()
    const speechEnd = Math.max(this.turnStart, this.lastVoiceAt)
    const unconfirmed = this.pendingPartial ? this.partial : ''
    if (text) {
      this.emit('endOfTurn', {
        turnIndex: this.turnIndex,
        transcript: text,
        start: this.turnStart,
        speechEnd,
        eotReceivedAt: this.now(),
        trigger,
        confidence: 0
      })
    }
    // Closes the TurnManager's turn; an unconfirmed partial becomes its last words.
    this.emit('final', {
      text: unconfirmed,
      start: this.turnStart,
      end: speechEnd,
      confidence: 0,
      endOfUtterance: true
    })
    if (unconfirmed) this.late = { speechEnd, until: this.now() + LATE_RESULT_MS }
    this.inTurn = false
    this.turnIndex++
    this.committed = ''
    this.partial = ''
    this.pendingPartial = false
    this.providerEou = false
    this.eagerText = null
  }

  /** Forget everything (connection restarted, capture stopped). */
  reset(): void {
    this.inTurn = false
    this.committed = ''
    this.partial = ''
    this.pendingPartial = false
    this.providerEou = false
    this.eagerText = null
    this.voicedRun = 0
    this.late = null
  }
}
