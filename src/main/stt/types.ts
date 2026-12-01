/**
 * Speech-to-text provider interface. One provider instance handles one audio source
 * (one connection per source keeps "Them" and "Me" apart).
 *
 * Times in events are wall-clock milliseconds (epoch), mapped from the provider's own
 * stream offsets, so segments from both sources can be ordered together.
 */
import type { AudioSource } from '@shared/audio'

export interface SttStartOptions {
  /** Provider language code, e.g. 'en' or 'multi'. */
  language: string
  /** Terms to boost (names, product words) from the session vocabulary. */
  keywords: string[]
  source: AudioSource
  /** Turn sensitivity (0 = patient, 1 = quick): Flux's end-of-turn thresholds. */
  turnSensitivity?: number | undefined
}

export interface SttText {
  text: string
  start: number
  end: number
  confidence: number
}

export type SttPartial = SttText

export interface SttFinal extends SttText {
  /** The speaker finished the utterance (pause detected): close the segment. */
  endOfUtterance: boolean
}

export interface SttError {
  message: string
  /** True if the provider gave up (e.g. invalid API key); false if it will retry. */
  fatal: boolean
}

export type SttStatus =
  | { state: 'connecting' }
  | { state: 'open' }
  | { state: 'reconnecting'; attempt: number; retryInMs: number }
  | { state: 'closed' }

/**
 * Turn events, from providers with model-based turn detection (Deepgram Flux). `turnIndex` is
 * the provider's own counter for this connection (it restarts after a reconnect); the
 * TurnManager numbers turns across the whole session.
 */
export interface SttTurnStart {
  turnIndex: number
  /** Wall-clock start of the turn's first word (ms). */
  start: number
}

export interface SttEagerEndOfTurn {
  turnIndex: number
  /** Likely the final transcript: draft a reply now, cancel it on 'turnResumed'. */
  transcript: string
  start: number
  /** speech_end: wall-clock end of the last word (ms). */
  speechEnd: number
}

export interface SttTurnResumed {
  turnIndex: number
}

export interface SttEndOfTurn {
  turnIndex: number
  transcript: string
  start: number
  /** speech_end: wall-clock end of the last word (ms). */
  speechEnd: number
  /** eot_received: when the EndOfTurn message arrived (ms, wall clock). */
  eotReceivedAt: number
  /** What ended the turn: 'model', 'timeout', 'manual' (ForceEndTurn) or another value. */
  trigger: string
  confidence: number
}

export interface SttEvents {
  partial: SttPartial
  final: SttFinal
  startOfTurn: SttTurnStart
  eagerEndOfTurn: SttEagerEndOfTurn
  turnResumed: SttTurnResumed
  endOfTurn: SttEndOfTurn
  error: SttError
  status: SttStatus
}

export interface SttProvider {
  start(opts: SttStartOptions): Promise<void>
  /**
   * Mono 16 kHz PCM16 audio. `capturedAt` is the wall-clock time (ms) the chunk starts;
   * defaults to now minus the chunk's duration.
   */
  pushAudio(chunk: Int16Array, capturedAt?: number): void
  /** Ask the provider to finish the current utterance now (e.g. the voice gate closed). */
  flush?(): void
  /**
   * New boost terms mid-session. Returns true if the live connection took them (Flux
   * `Configure`); false means they apply only from the next connection.
   */
  updateKeywords?(keywords: string[]): boolean
  /** New turn sensitivity mid-session; true if the live connection took it (Flux). */
  updateTurnSensitivity?(sensitivity: number): boolean
  stop(): Promise<void>
  on<E extends keyof SttEvents>(event: E, cb: (payload: SttEvents[E]) => void): void
}
