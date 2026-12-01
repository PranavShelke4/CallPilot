/**
 * OpenAI Realtime API, transcription session (GA interface).
 * Docs: https://developers.openai.com/api/docs/guides/realtime-transcription
 *   - wss://api.openai.com/v1/realtime?intent=transcription, `Authorization: Bearer <key>`
 *     (no OpenAI-Beta header on the GA interface)
 *   - session.update { session: { type: "transcription", audio.input.format audio/pcm 24 kHz,
 *     transcription { model, languages, keywords }, turn_detection: null } }
 *   - audio: input_audio_buffer.append with base64 PCM16 at 24 kHz ONLY, so our 16 kHz
 *     audio is resampled here
 *   - gpt-live-transcribe has no server VAD: the client commits each utterance
 *     (input_audio_buffer.commit) - our voice gate's speech-end is that moment
 *   - server: input_audio_buffer.committed { item_id },
 *     conversation.item.input_audio_transcription.delta / .completed / .failed, error
 *   - no word timestamps: segment times come from the audio we committed
 *   - sessions last at most 60 minutes (the engine reconnects)
 */
import { floatToPcm16, Resampler } from '@shared/dsp'
import type { AdapterContext, AdapterEvent, SttAdapter } from '../streaming'
import type { SttStartOptions } from '../types'
import { STT_MODELS } from '@shared/llmModels'

export const OPENAI_REALTIME_URL = 'wss://api.openai.com/v1/realtime'
/** OpenAI's recommended live transcription model. */
export const OPENAI_TRANSCRIBE_MODEL = STT_MODELS.openai.id
const RATE = 24_000

interface Range {
  start: number
  end: number
}

/** Keywords may not contain <, > or line breaks (the session update is rejected otherwise). */
export function cleanKeywords(words: readonly string[]): string[] {
  return words
    .map((w) =>
      w
        .replace(/[<>\r\n]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean)
    .slice(0, 100)
}

export class OpenAiTranscribeAdapter implements SttAdapter {
  readonly name = 'OpenAI'
  readonly keepAlive = { kind: 'ping', everyMs: 30_000 } as const
  readonly silenceOnReady = false
  private resampler = new Resampler(16_000, RATE)
  /** Stream position where the uncommitted audio began (null = buffer empty). */
  private turnStart: number | null = null
  /** Committed ranges waiting for their item_id, oldest first. */
  private pendingRanges: Range[] = []
  private items = new Map<string, Range & { text: string }>()
  private closing = false

  url(_opts: SttStartOptions, baseUrl = OPENAI_REALTIME_URL): string {
    const url = new URL(baseUrl)
    url.searchParams.set('intent', 'transcription')
    return url.toString()
  }

  headers(apiKey: string): Record<string, string> {
    return { Authorization: `Bearer ${apiKey}` }
  }

  onOpen(opts: SttStartOptions, ctx: AdapterContext): boolean {
    this.resampler = new Resampler(16_000, RATE)
    this.turnStart = null
    this.pendingRanges = []
    this.items.clear()
    this.closing = false
    const keywords = cleanKeywords(opts.keywords)
    ctx.send(
      JSON.stringify({
        type: 'session.update',
        session: {
          type: 'transcription',
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: RATE },
              transcription: {
                model: OPENAI_TRANSCRIBE_MODEL,
                ...(opts.language === 'hinglish'
                  ? { languages: ['hi', 'en'] }
                  : opts.language !== 'multi'
                    ? { languages: [opts.language] }
                    : {}),
                ...(keywords.length ? { keywords } : {})
              },
              turn_detection: null
            }
          }
        }
      })
    )
    // Messages on one socket are processed in order: audio can follow immediately.
    return true
  }

  encodeAudio(pcm: Int16Array, ctx: AdapterContext): string | null {
    if (this.turnStart === null) this.turnStart = ctx.position()
    const out: number[] = []
    const input = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i++) input[i] = pcm[i]! / 32768
    this.resampler.process(input, input.length, (s) => out.push(floatToPcm16(s)))
    if (out.length === 0) return null
    const bytes = Buffer.from(Int16Array.from(out).buffer)
    return JSON.stringify({ type: 'input_audio_buffer.append', audio: bytes.toString('base64') })
  }

  private commit(ctx: AdapterContext): void {
    if (this.turnStart === null) return // committing an empty buffer is an error
    this.pendingRanges.push({ start: this.turnStart, end: ctx.position() })
    this.turnStart = null
    ctx.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
  }

  private maybeEnded(): AdapterEvent[] {
    return this.closing && this.pendingRanges.length === 0 && this.items.size === 0
      ? [{ type: 'ended' }]
      : []
  }

  handleMessage(raw: string): AdapterEvent[] {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return []
    }
    const itemId = typeof msg['item_id'] === 'string' ? msg['item_id'] : ''
    switch (msg['type']) {
      case 'input_audio_buffer.committed': {
        const range = this.pendingRanges.shift()
        if (range && itemId) this.items.set(itemId, { ...range, text: '' })
        return []
      }
      case 'conversation.item.input_audio_transcription.delta': {
        const item = this.items.get(itemId)
        if (!item || typeof msg['delta'] !== 'string') return []
        item.text += msg['delta']
        return [{ type: 'partial', text: item.text.trim(), start: item.start, end: item.end }]
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const item = this.items.get(itemId)
        this.items.delete(itemId)
        const text =
          typeof msg['transcript'] === 'string'
            ? msg['transcript'].trim()
            : (item?.text.trim() ?? '')
        return [
          { type: 'final', text, start: item?.start, end: item?.end, endOfUtterance: true },
          ...this.maybeEnded()
        ]
      }
      case 'conversation.item.input_audio_transcription.failed': {
        this.items.delete(itemId)
        const error = (msg['error'] ?? {}) as { message?: unknown }
        return [
          {
            type: 'error',
            message: `OpenAI could not transcribe a segment: ${String(error.message ?? 'unknown error')}`,
            fatal: false
          },
          ...this.maybeEnded()
        ]
      }
      case 'error': {
        const error = (msg['error'] ?? {}) as { message?: unknown; code?: unknown; type?: unknown }
        const code = typeof error.code === 'string' ? error.code : ''
        // OpenAI's own text for a bad key echoes part of the key: never show it.
        if (code === 'invalid_api_key') {
          return [
            {
              type: 'error',
              message: 'OpenAI rejected the API key. Check it in Settings > API keys.',
              fatal: true
            }
          ]
        }
        const fatal = code === 'insufficient_quota' || code === 'model_not_found'
        return [
          { type: 'error', message: `OpenAI: ${String(error.message ?? code ?? 'error')}`, fatal }
        ]
      }
      default:
        return []
    }
  }

  flush(ctx: AdapterContext): void {
    this.commit(ctx)
  }

  /** Commit what's left, then close once every committed segment has its transcript. */
  requestClose(ctx: AdapterContext): boolean {
    this.commit(ctx)
    this.closing = true
    return this.pendingRanges.length === 0 && this.items.size === 0 // nothing pending
  }

  describeClose(code: number, reason: string): { message: string; fatal: boolean } {
    if (code === 1006) return { message: 'Lost the connection to OpenAI', fatal: false }
    return {
      message: `OpenAI connection closed (${code}${reason ? `: ${reason}` : ''})`,
      fatal: false
    }
  }
}
