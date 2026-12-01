/**
 * Speechmatics real-time API (v2).
 * Docs: https://docs.speechmatics.com/rt-api-ref
 *   - wss://global.rt.speechmatics.com/v2 (routes to the nearest region)
 *   - auth: `Authorization: Bearer <key>`
 *   - client sends StartRecognition, must wait for RecognitionStarted, then binary audio;
 *     EndOfStream { last_seq_no } at the end
 *   - server: AddPartialTranscript / AddTranscript (metadata.transcript, start_time/end_time
 *     in seconds), EndOfUtterance (with end_of_utterance_silence_trigger), EndOfTranscript,
 *     Error (then the connection closes), Warning, Info
 *   - idle timeout: no audio or ping for 3 minutes; close codes 4001 not authorised etc.
 *   - realtime has no "auto" language; multilingual needs the melia-1 model with "multi"
 */
import type { AdapterContext, AdapterEvent, SttAdapter } from '../streaming'
import type { SttStartOptions } from '../types'
import { STT_MODELS } from '@shared/llmModels'

export const SPEECHMATICS_URL = 'wss://global.rt.speechmatics.com/v2'

/** Errors that retrying can't fix. */
const FATAL_ERRORS = new Set([
  'not_authorised',
  'not_allowed',
  'invalid_model',
  'invalid_language',
  'invalid_config',
  'invalid_audio_type',
  'invalid_message',
  'timelimit_exceeded' // the contract's usage quota is used up
])

const FATAL_CLOSE: Record<number, string> = {
  4001: 'not authorised: check the API key in Settings > API keys',
  4003: 'not allowed for this account',
  4004: 'invalid model',
  4006: 'the usage quota for this account has been reached'
}

export function startRecognition(opts: SttStartOptions): object {
  const multi = opts.language === 'multi'
  const vocab = opts.keywords.map((k) => k.trim()).filter(Boolean)
  return {
    message: 'StartRecognition',
    audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: 16_000 },
    transcription_config: {
      // No Hindi-English bilingual pack: Hinglish is transcribed as Hindi.
      language: opts.language === 'hinglish' ? 'hi' : opts.language,
      model: multi ? STT_MODELS.speechmatics.multilingualId : STT_MODELS.speechmatics.id,
      enable_partials: true,
      // melia-1 rejects max_delay and end_of_utterance_silence_trigger.
      ...(multi
        ? {}
        : {
            max_delay: 1,
            max_delay_mode: 'flexible',
            conversation_config: { end_of_utterance_silence_trigger: 0.5 }
          }),
      ...(vocab.length ? { additional_vocab: vocab } : {})
    }
  }
}

export class SpeechmaticsAdapter implements SttAdapter {
  readonly name = 'Speechmatics'
  /** Idle timeout is 3 minutes without audio or pings. */
  readonly keepAlive = { kind: 'ping', everyMs: 30_000 } as const
  readonly silenceOnReady = false
  private framesSent = 0

  url(_opts: SttStartOptions, baseUrl = SPEECHMATICS_URL): string {
    return baseUrl
  }

  headers(apiKey: string): Record<string, string> {
    return { Authorization: `Bearer ${apiKey}` }
  }

  onOpen(opts: SttStartOptions, ctx: AdapterContext): boolean {
    this.framesSent = 0
    ctx.send(JSON.stringify(startRecognition(opts)))
    return false // audio only after RecognitionStarted
  }

  encodeAudio(pcm: Int16Array): Buffer {
    this.framesSent++
    return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  }

  handleMessage(raw: string): AdapterEvent[] {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return []
    }
    const meta = (msg['metadata'] ?? {}) as {
      transcript?: unknown
      start_time?: unknown
      end_time?: unknown
    }
    const time = (v: unknown) => (typeof v === 'number' ? v : undefined)
    switch (msg['message']) {
      case 'RecognitionStarted':
        return [{ type: 'ready' }]
      case 'AddPartialTranscript': {
        const text = typeof meta.transcript === 'string' ? meta.transcript.trim() : ''
        return text
          ? [{ type: 'partial', text, start: time(meta.start_time), end: time(meta.end_time) }]
          : []
      }
      case 'AddTranscript': {
        const text = typeof meta.transcript === 'string' ? meta.transcript.trim() : ''
        return text
          ? [
              {
                type: 'final',
                text,
                start: time(meta.start_time),
                end: time(meta.end_time),
                endOfUtterance: false
              }
            ]
          : []
      }
      case 'EndOfUtterance':
        return [
          {
            type: 'final',
            text: '',
            start: time(meta.start_time),
            end: time(meta.end_time),
            endOfUtterance: true
          }
        ]
      case 'EndOfTranscript':
        return [{ type: 'ended' }]
      case 'Error': {
        const type = typeof msg['type'] === 'string' ? msg['type'] : 'unknown_error'
        const reason = typeof msg['reason'] === 'string' ? msg['reason'] : ''
        return [
          {
            type: 'error',
            message: `Speechmatics: ${type}${reason ? ` (${reason})` : ''}`,
            fatal: FATAL_ERRORS.has(type)
          }
        ]
      }
      default:
        return [] // AudioAdded, Info, Warning
    }
  }

  /** Speechmatics ends utterances itself (end_of_utterance_silence_trigger). */
  flush(): void {}

  /** EndOfStream: the server sends the remaining AddTranscript, then EndOfTranscript. */
  requestClose(ctx: AdapterContext): boolean {
    ctx.send(JSON.stringify({ message: 'EndOfStream', last_seq_no: this.framesSent }))
    return false
  }

  describeClose(code: number, reason: string): { message: string; fatal: boolean } {
    const fatal = FATAL_CLOSE[code]
    if (fatal) return { message: `Speechmatics: ${fatal} (${code})`, fatal: true }
    if (code === 4005)
      return { message: 'Speechmatics: too many concurrent sessions (4005)', fatal: false }
    if (code === 1006) return { message: 'Lost the connection to Speechmatics', fatal: false }
    return {
      message: `Speechmatics connection closed (${code}${reason ? `: ${reason}` : ''})`,
      fatal: false
    }
  }
}
