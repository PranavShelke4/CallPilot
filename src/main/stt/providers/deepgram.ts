/**
 * Deepgram live streaming (v1/listen, Nova-3).
 * Docs: https://developers.deepgram.com/reference/speech-to-text/listen-streaming
 *   - auth: `Authorization: Token <key>`; audio: binary linear16 frames
 *   - KeepAlive / Finalize / CloseStream text messages; ~10 s idle timeout
 *   - Results (is_final, speech_final), UtteranceEnd
 */
import type { AdapterContext, AdapterEvent, SttAdapter } from '../streaming'
import type { SttStartOptions } from '../types'
import {
  buildListenUrl,
  CLOSE_STREAM,
  FINALIZE,
  KEEP_ALIVE,
  parseDeepgramMessage
} from './deepgramProtocol'

export class DeepgramAdapter implements SttAdapter {
  readonly name = 'Deepgram'
  readonly keepAlive = { kind: 'text', message: KEEP_ALIVE, everyMs: 4000 } as const
  /** Deepgram expects audio within ~10 s of opening. */
  readonly silenceOnReady = true

  url(opts: SttStartOptions, baseUrl?: string): string {
    return buildListenUrl(
      {
        language: opts.language,
        keyterms: opts.keywords,
        sampleRate: 16_000,
        fillerWords: opts.source === 'mic' && /^en(-|$)/.test(opts.language)
      },
      baseUrl
    )
  }

  headers(apiKey: string): Record<string, string> {
    return { Authorization: `Token ${apiKey}` }
  }

  onOpen(): boolean {
    return true
  }

  encodeAudio(pcm: Int16Array): Buffer {
    return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  }

  handleMessage(raw: string): AdapterEvent[] {
    const msg = parseDeepgramMessage(raw)
    switch (msg.type) {
      case 'Results':
        if (msg.isFinal) {
          return [
            {
              type: 'final',
              text: msg.transcript,
              start: msg.start,
              end: msg.end,
              confidence: msg.confidence,
              endOfUtterance: msg.speechFinal
            }
          ]
        }
        return msg.transcript
          ? [
              {
                type: 'partial',
                text: msg.transcript,
                start: msg.start,
                end: msg.end,
                confidence: msg.confidence
              }
            ]
          : []
      case 'UtteranceEnd':
        return [
          {
            type: 'final',
            text: '',
            start: msg.lastWordEnd,
            end: msg.lastWordEnd,
            endOfUtterance: true
          }
        ]
      case 'Error':
        return [{ type: 'error', message: `Deepgram: ${msg.description}`, fatal: false }]
      default:
        return []
    }
  }

  flush(ctx: AdapterContext): void {
    ctx.send(FINALIZE)
  }

  /** CloseStream: Deepgram sends the remaining results, then closes the socket itself. */
  requestClose(ctx: AdapterContext): boolean {
    ctx.send(CLOSE_STREAM)
    return false
  }

  describeClose(code: number, reason: string): { message: string; fatal: boolean } {
    const detail = reason ? `: ${reason}` : ''
    if (code === 1008)
      return { message: `Deepgram could not decode the audio (1008${detail})`, fatal: false }
    if (code === 1011) {
      return {
        message: `Deepgram closed the connection (timeout or server error, 1011${detail})`,
        fatal: false
      }
    }
    if (code === 1006) return { message: 'Lost the connection to Deepgram', fatal: false }
    return { message: `Deepgram connection closed (${code}${detail})`, fatal: false }
  }
}
