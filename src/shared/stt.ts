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

/** The turn sensitivity setting's default (Settings > Transcription). */
export const DEFAULT_TURN_SENSITIVITY = 0.5

/**
 * Flux's end-of-turn settings for the turn sensitivity (0 = patient, 1 = quick). The default
 * 0.5 gives eot 0.78, eager 0.55, timeout 5 s; patient waits for more confidence (0.90 / 0.67,
 * 7 s), quick ends on less (0.66 / 0.43, 3 s).
 */
export function fluxSettingsFor(sensitivity = DEFAULT_TURN_SENSITIVITY): FluxSettings {
  const s = Math.min(1, Math.max(0, sensitivity))
  const eotThreshold = Math.round((0.9 - s * 0.24) * 100) / 100
  return {
    eotThreshold,
    eagerEotThreshold: Math.round((eotThreshold - 0.23) * 100) / 100,
    eotTimeoutMs: Math.round(7000 - s * 4000)
  }
}

export const FLUX_DEFAULTS: FluxSettings = fluxSettingsFor(DEFAULT_TURN_SENSITIVITY)

/**
 * The turn sensitivity slider's value text: Flux's end-of-turn threshold and the pause our
 * TurnDetector needs, e.g. "0.78 · 700 ms".
 */
export function describeTurnSensitivity(sensitivity: number): string {
  const flux = fluxSettingsFor(sensitivity)
  const { endMs } = turnTimings(sensitivity)
  return `${flux.eotThreshold.toFixed(2)} · ${endMs} ms`
}

// --- Hinglish ---------------------------------------------------------------------------

export const HINGLISH = 'hinglish'

/**
 * How well each provider handles Hinglish (Hindi-English code-switching), from the providers'
 * docs (checked 2026-12-01). The default is the best documented one; Settings can change it.
 */
export const HINGLISH_SUPPORT: Record<SttProviderId, { rank: number; note: string }> = {
  deepgram: { rank: 1, note: 'Nova-3 multilingual code-switching, Hindi included (recommended)' },
  assemblyai: { rank: 2, note: 'code-switches by default; Hindi listed' },
  'deepgram-flux': { rank: 3, note: 'Flux multilingual, Hindi included' },
  openai: { rank: 4, note: 'Hindi + English languages; code-switching not documented' },
  speechmatics: { rank: 5, note: 'Hindi only: no Hindi-English bilingual pack' }
}

export const DEFAULT_HINGLISH_PROVIDER: SttProviderId = 'deepgram'

/** The provider that transcribes: the Hinglish choice for Hinglish, else the selected one. */
export function primarySttProvider(settings: {
  sttProvider: SttProviderId
  transcriptionLanguage: string
  hinglishProvider?: SttProviderId | undefined
}): SttProviderId {
  return settings.transcriptionLanguage === HINGLISH
    ? (settings.hinglishProvider ?? DEFAULT_HINGLISH_PROVIDER)
    : settings.sttProvider
}

/** Deepgram Flux has an English model and a multilingual one (en, es, fr, de, hi, ru, pt, ja, it, nl). */
export const FLUX_LANGUAGES = [
  'en',
  'multi',
  HINGLISH,
  'es',
  'fr',
  'de',
  'hi',
  'ru',
  'pt',
  'ja',
  'it',
  'nl'
]

// --- Failover -------------------------------------------------------------------------------

/** No partials for this long while the audio shows speech: the provider counts as stalled. */
export const FAILOVER_STALL_MS = 4000
/** Reconnect attempts in a row after which a provider counts as failing. */
export const FAILOVER_RECONNECTS = 3

/**
 * Providers to try, in order: the primary, then the others (for Hinglish, best-suited first).
 * `available` filters to providers that can run (a key saved, or CallPilot cloud).
 */
export function failoverOrder(
  primary: SttProviderId,
  language: string,
  available: (id: SttProviderId) => boolean
): SttProviderId[] {
  const others =
    language === HINGLISH
      ? [...STT_PROVIDERS].sort((a, b) => HINGLISH_SUPPORT[a].rank - HINGLISH_SUPPORT[b].rank)
      : [...STT_PROVIDERS]
  const order = [primary, ...others.filter((id) => id !== primary)]
  return order.filter(
    (id) =>
      available(id) &&
      // Flux only covers its languages; it stays if the user picked it anyway.
      (id !== 'deepgram-flux' || id === primary || FLUX_LANGUAGES.includes(language))
  )
}

// --- Turn detection for providers without it ----------------------------------------------

/** Our TurnDetector's base timings (ms of silence), at the default turn sensitivity. */
export interface TurnTimings {
  /** Silence before an eager end of turn (draft now). */
  eagerMs: number
  /** Silence before the end of turn. */
  endMs: number
  /** Extra wait for the provider's final text before ending on the interim text. */
  finalGraceMs: number
}

export const TURN_DETECTOR_DEFAULTS: TurnTimings = { eagerMs: 350, endMs: 700, finalGraceMs: 600 }

/**
 * Timings for the turn sensitivity setting (0 = patient, 1 = quick; default 0.5 gives the
 * defaults): scaled between 1.6x and 0.5x.
 */
export function turnTimings(sensitivity = 0.5): TurnTimings {
  const s = Math.min(1, Math.max(0, sensitivity))
  const scale = s <= 0.5 ? 1.6 - (s / 0.5) * 0.6 : 1 - ((s - 0.5) / 0.5) * 0.5
  return {
    eagerMs: Math.round(TURN_DETECTOR_DEFAULTS.eagerMs * scale),
    endMs: Math.round(TURN_DETECTOR_DEFAULTS.endMs * scale),
    finalGraceMs: TURN_DETECTOR_DEFAULTS.finalGraceMs
  }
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
