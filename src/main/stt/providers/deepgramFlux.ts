/**
 * Deepgram Flux (v2/listen): streaming speech-to-text with model-based turn detection.
 * Docs (read 2026-12-01): https://developers.deepgram.com/docs/flux/quickstart,
 * /reference/speech-to-text/listen-flux, /docs/flux/state, /docs/flux/configuration,
 * /docs/flux/configure
 *   - wss://api.deepgram.com/v2/listen?model=flux-general-en&encoding=linear16&sample_rate=16000
 *     (flux-general-multi with repeated language_hint for other languages, Hinglish = en + hi)
 *     plus eot_threshold (0.5-1.0), eager_eot_threshold (0.3-0.9, must be <= eot_threshold;
 *     EagerEndOfTurn/TurnResumed only arrive when it is set), eot_timeout_ms (500-60000) and
 *     one `keyterm` parameter per term
 *   - auth: `Authorization: Token <key>` (a Deepgram JWT works as `Bearer`)
 *   - audio: binary linear16; 80 ms chunks are strongly recommended
 *   - server: Connected, then TurnInfo with event Update | StartOfTurn | EagerEndOfTurn |
 *     TurnResumed | EndOfTurn (turn_index, transcript, words[{word, confidence, start, end}],
 *     audio_window_start/end in seconds, end_of_turn_confidence, trigger on EndOfTurn),
 *     ConfigureSuccess / ConfigureFailure, Warning, Error
 *   - client: CloseStream, ForceEndTurn, Configure {keyterms | thresholds}. There is no
 *     KeepAlive message, so silence keeps the connection alive between turns.
 *
 * The voice gate stops sending audio when the user goes quiet. Flux decides the end of a turn
 * from the audio, so on flush a little trailing silence is sent; if the turn still hasn't
 * ended by the time Flux's own eot_timeout_ms would have fired, ForceEndTurn closes it.
 */
import { AUDIO_CHUNK_MS } from '@shared/audio'
import { STT_MODELS } from '@shared/llmModels'
import { FLUX_DEFAULTS, fluxSettingsFor, type FluxSettings } from '@shared/stt'
import { DEFAULT_VAD } from '../../audio/vad'
import type { AdapterContext, AdapterEvent, SttAdapter } from '../streaming'
import type { SttStartOptions } from '../types'

export const FLUX_URL = 'wss://api.deepgram.com/v2/listen'
export const FLUX_MAX_KEYTERMS = 100
const CLOSE_STREAM = JSON.stringify({ type: 'CloseStream' })
const FORCE_END_TURN = JSON.stringify({ type: 'ForceEndTurn' })
/** Trailing silence sent on flush, after the voice gate's own hangover. */
const FLUSH_SILENCE_MS = 400
/** Quiet audio Flux has already heard when the gate closes: hangover + flush silence. */
const QUIET_SENT_MS = DEFAULT_VAD.hangoverChunks * AUDIO_CHUNK_MS + FLUSH_SILENCE_MS

interface FluxWord {
  word?: string
  confidence?: number
  start?: number
  end?: number
}

interface TurnInfo {
  type: 'TurnInfo'
  event: string
  turn_index: number
  transcript: string
  words: FluxWord[]
  audio_window_start: number
  audio_window_end: number
  end_of_turn_confidence: number
  trigger?: string
}

const num = (v: unknown, fallback: number): number => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback
}

/** Clamps thresholds to Flux's documented ranges (eager <= eot). */
export function fluxThresholds(settings: Partial<FluxSettings> = {}): FluxSettings {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
  const eotThreshold = clamp(settings.eotThreshold ?? FLUX_DEFAULTS.eotThreshold, 0.5, 1)
  const eagerEotThreshold = clamp(
    settings.eagerEotThreshold ?? FLUX_DEFAULTS.eagerEotThreshold,
    0.3,
    Math.min(0.9, eotThreshold)
  )
  const eotTimeoutMs = Math.round(
    clamp(settings.eotTimeoutMs ?? FLUX_DEFAULTS.eotTimeoutMs, 500, 60_000)
  )
  return { eotThreshold, eagerEotThreshold, eotTimeoutMs }
}

/** Boost terms as Flux takes them: trimmed, unique, at most 100. */
export function fluxKeyterms(terms: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of terms) {
    const term = raw.trim().replace(/\s+/g, ' ')
    const key = term.toLowerCase()
    if (!term || seen.has(key)) continue
    seen.add(key)
    out.push(term)
    if (out.length === FLUX_MAX_KEYTERMS) break
  }
  return out
}

/** Flux's English model for English; its multilingual model (with hints) for anything else. */
export function fluxModel(language: string): { model: string; hints: string[] } {
  const base = language.split('-')[0] ?? language
  if (base === 'en') return { model: STT_MODELS['deepgram-flux'].id, hints: [] }
  const hints = language === 'hinglish' ? ['en', 'hi'] : language === 'multi' ? [] : [base]
  return { model: STT_MODELS['deepgram-flux'].multilingualId, hints }
}

export function buildFluxUrl(
  opts: Pick<SttStartOptions, 'keywords'> & { language?: string },
  settings: FluxSettings,
  baseUrl = FLUX_URL
): string {
  const url = new URL(baseUrl)
  const q = url.searchParams
  const { model, hints } = fluxModel(opts.language ?? 'en')
  q.set('model', model)
  // language_hint is only valid on flux-general-multi.
  for (const hint of hints) q.append('language_hint', hint)
  q.set('encoding', 'linear16')
  q.set('sample_rate', '16000')
  q.set('eot_threshold', String(settings.eotThreshold))
  q.set('eager_eot_threshold', String(settings.eagerEotThreshold))
  q.set('eot_timeout_ms', String(settings.eotTimeoutMs))
  // One parameter per term; URLSearchParams encodes spaces in phrases as "+".
  for (const term of fluxKeyterms(opts.keywords)) q.append('keyterm', term)
  return url.toString()
}

/** The turn's time span in stream seconds: first word start .. last word end. */
function span(msg: TurnInfo): { start: number; end: number } {
  const words = msg.words.filter((w) => typeof w.end === 'number' || typeof w.start === 'number')
  const first = words[0]
  const last = words.at(-1)
  return {
    start: num(first?.start, msg.audio_window_start),
    end: num(last?.end ?? last?.start, msg.audio_window_end)
  }
}

export function parseTurnInfo(raw: Record<string, unknown>): TurnInfo {
  return {
    type: 'TurnInfo',
    event: String(raw['event'] ?? ''),
    turn_index: num(raw['turn_index'], 0),
    transcript: String(raw['transcript'] ?? '').trim(),
    words: Array.isArray(raw['words']) ? (raw['words'] as FluxWord[]) : [],
    audio_window_start: num(raw['audio_window_start'], 0),
    audio_window_end: num(raw['audio_window_end'], 0),
    end_of_turn_confidence: num(raw['end_of_turn_confidence'], 0),
    ...(typeof raw['trigger'] === 'string' ? { trigger: raw['trigger'] } : {})
  }
}

export class DeepgramFluxAdapter implements SttAdapter {
  readonly name = 'Deepgram Flux'
  /** No KeepAlive message in Flux: 80 ms of silence after 5 s without audio. */
  readonly keepAlive = { kind: 'silence', ms: 80, everyMs: 5000 } as const
  readonly silenceOnReady = false
  readonly minFrameMs = 80
  readonly flushSilenceMs = FLUSH_SILENCE_MS
  /** Fixed thresholds (tests); otherwise they follow the options' turn sensitivity. */
  private readonly fixed: Partial<FluxSettings> | null
  private settings: FluxSettings
  private inTurn = false
  private forceTimer: ReturnType<typeof setTimeout> | undefined

  constructor(settings?: Partial<FluxSettings>) {
    this.fixed = settings ?? null
    this.settings = fluxThresholds(settings)
  }

  private settingsFor(opts: SttStartOptions): FluxSettings {
    return fluxThresholds(this.fixed ?? fluxSettingsFor(opts.turnSensitivity))
  }

  url(opts: SttStartOptions, baseUrl?: string): string {
    this.settings = this.settingsFor(opts)
    return buildFluxUrl(opts, this.settings, baseUrl)
  }

  headers(apiKey: string): Record<string, string> {
    return { Authorization: `Token ${apiKey}` }
  }

  /** Wait for Connected before sending audio. */
  onOpen(): boolean {
    this.inTurn = false
    return false
  }

  encodeAudio(pcm: Int16Array): Buffer {
    // Speech again before the forced end: the turn carries on (Flux never saw the gap).
    if (this.forceTimer && pcm.some((v) => v !== 0)) this.cancelForce()
    return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  }

  handleMessage(raw: string): AdapterEvent[] {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return []
    }
    switch (msg['type']) {
      case 'Connected':
        return [{ type: 'ready' }]
      case 'TurnInfo':
        return this.turnInfo(parseTurnInfo(msg))
      case 'ConfigureFailure':
        return [
          {
            type: 'error',
            message: `Deepgram Flux rejected the new keyterms: ${String(msg['description'] ?? msg['code'] ?? '')}`,
            fatal: false
          }
        ]
      case 'Error':
        return [
          {
            type: 'error',
            message: `Deepgram Flux: ${String(msg['description'] ?? msg['code'] ?? 'error')}`,
            fatal: false
          }
        ]
      default:
        return [] // ConfigureSuccess, Warning
    }
  }

  private turnInfo(msg: TurnInfo): AdapterEvent[] {
    const { start, end } = span(msg)
    const base = { turnIndex: msg.turn_index, transcript: msg.transcript, start, end }
    const partial: AdapterEvent[] = msg.transcript
      ? [{ type: 'partial', text: msg.transcript, start, end }]
      : []
    switch (msg.event) {
      case 'StartOfTurn':
        this.inTurn = true
        return [{ type: 'turn', event: 'start', ...base }, ...partial]
      case 'Update':
        if (msg.transcript) this.inTurn = true
        return partial
      case 'EagerEndOfTurn':
        return [{ type: 'turn', event: 'eager', ...base }, ...partial]
      case 'TurnResumed':
        return [{ type: 'turn', event: 'resumed', ...base }, ...partial]
      case 'EndOfTurn':
        this.inTurn = false
        this.cancelForce()
        return [
          {
            type: 'turn',
            event: 'end',
            ...base,
            confidence: msg.end_of_turn_confidence,
            trigger: msg.trigger ?? 'model'
          },
          // The turn's final text; closes the transcript segment.
          { type: 'final', text: msg.transcript, start, end, endOfUtterance: true }
        ]
      default:
        return partial
    }
  }

  /** The voice gate closed: Flux gets trailing silence (engine), and a forced end as a backstop. */
  flush(ctx: AdapterContext): void {
    if (!this.inTurn) return
    this.cancelForce()
    const after = Math.max(0, this.settings.eotTimeoutMs - QUIET_SENT_MS)
    this.forceTimer = setTimeout(() => {
      this.forceTimer = undefined
      if (this.inTurn) ctx.send(FORCE_END_TURN)
    }, after)
  }

  /**
   * Live changes with Configure: new boost terms (each Configure replaces the whole list) or new
   * end-of-turn thresholds (the turn sensitivity slider).
   */
  configure(
    opts: SttStartOptions,
    ctx: AdapterContext,
    change: 'keyterms' | 'thresholds' = 'keyterms'
  ): boolean {
    if (change === 'keyterms') {
      ctx.send(JSON.stringify({ type: 'Configure', keyterms: fluxKeyterms(opts.keywords) }))
      return true
    }
    this.settings = this.settingsFor(opts)
    ctx.send(
      JSON.stringify({
        type: 'Configure',
        thresholds: {
          eager_eot_threshold: this.settings.eagerEotThreshold,
          eot_threshold: this.settings.eotThreshold,
          eot_timeout_ms: this.settings.eotTimeoutMs
        }
      })
    )
    return true
  }

  /** CloseStream: Flux finishes, then closes the socket (the engine times out after 3 s). */
  requestClose(ctx: AdapterContext): boolean {
    this.cancelForce()
    ctx.send(CLOSE_STREAM)
    return false
  }

  onClose(): void {
    this.cancelForce()
    this.inTurn = false
  }

  private cancelForce(): void {
    clearTimeout(this.forceTimer)
    this.forceTimer = undefined
  }

  describeHttpError(status: number): { message: string; fatal: boolean } {
    if (status === 401 || status === 403) {
      return {
        message: `Deepgram rejected the API key (HTTP ${status}). Check it in Settings > API keys.`,
        fatal: true
      }
    }
    if (status === 400) {
      // Bad parameters won't fix themselves on a retry.
      return { message: 'Deepgram Flux refused the connection settings (HTTP 400)', fatal: true }
    }
    return { message: `Deepgram Flux refused the connection (HTTP ${status})`, fatal: false }
  }

  describeClose(code: number, reason: string): { message: string; fatal: boolean } {
    const detail = reason ? `: ${reason}` : ''
    if (code === 1006) return { message: 'Lost the connection to Deepgram Flux', fatal: false }
    return { message: `Deepgram Flux connection closed (${code}${detail})`, fatal: false }
  }
}
