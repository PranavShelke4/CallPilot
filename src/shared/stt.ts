/** Speech-to-text providers the user can choose from (Settings > Transcription). */
import type { KeyProvider } from './keys'
import { STT_MODELS } from './llmModels'

export const STT_PROVIDERS = [
  'deepgram',
  'deepgram-flux',
  'assemblyai',
  'speechmatics',
  'openai'
] as const
export type SttProviderId = (typeof STT_PROVIDERS)[number]

export const STT_PROVIDER_INFO: Record<
  SttProviderId,
  { label: string; model: string; key: KeyProvider }
> = {
  deepgram: { label: 'Deepgram', model: STT_MODELS.deepgram.label, key: 'deepgram' },
  'deepgram-flux': {
    label: 'Deepgram Flux',
    model: STT_MODELS['deepgram-flux'].label,
    key: 'deepgram'
  },
  assemblyai: { label: 'AssemblyAI', model: STT_MODELS.assemblyai.label, key: 'assemblyai' },
  speechmatics: {
    label: 'Speechmatics',
    model: STT_MODELS.speechmatics.label,
    key: 'speechmatics'
  },
  openai: { label: 'OpenAI', model: STT_MODELS.openai.label, key: 'openai' }
}

export const STT_MODELS_FLUX_ID = STT_MODELS['deepgram-flux'].id

/** Providers that detect the end of a turn themselves (and open their sockets at start). */
export const TURN_PROVIDERS: readonly SttProviderId[] = ['deepgram-flux']

/** Deepgram Flux end-of-turn settings. */
export interface FluxSettings {
  /** Confidence for EndOfTurn (Flux range 0.5-1.0). */
  eotThreshold: number
  /** Confidence for EagerEndOfTurn (0.3-0.9, at most eotThreshold). */
  eagerEotThreshold: number
  /** Silence (ms) after which a turn ends regardless of confidence (500-60000). */
  eotTimeoutMs: number
}

export const FLUX_DEFAULTS: FluxSettings = {
  eotThreshold: 0.78,
  eagerEotThreshold: 0.55,
  eotTimeoutMs: 5000
}

/** Result of Settings > Transcription > "Test transcription". */
export interface SttTestResult {
  provider: SttProviderId
  /** Seconds of microphone audio streamed. */
  seconds: number
  transcript: string
  partials: number
  finals: number
  /** Average delay (ms) between the end of the audio and its result arriving. */
  partialLatencyMs: number | null
  finalLatencyMs: number | null
  /** Time (ms) from starting the test until the provider was connected. */
  connectMs: number | null
  error?: string | undefined
}

export interface SttTestProgress {
  elapsedMs: number
  totalMs: number
  text: string
}
