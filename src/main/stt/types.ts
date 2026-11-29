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

export interface SttEvents {
  partial: SttPartial
  final: SttFinal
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
  stop(): Promise<void>
  on<E extends keyof SttEvents>(event: E, cb: (payload: SttEvents[E]) => void): void
}
