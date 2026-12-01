/**
 * AssemblyAI Universal-Streaming (v3).
 * Docs: https://www.assemblyai.com/docs/api-reference/streaming-api/streaming-api
 *   - wss://streaming.assemblyai.com/v3/ws?speech_model=...&sample_rate=16000&encoding=pcm_s16le
 *   - auth: `Authorization: <key>` (no "Bearer")
 *   - audio: binary PCM frames of 50-1000 ms (capture frames are 40 ms, so the engine
 *     joins them: minFrameMs)
 *   - server: Begin, Turn (each Turn supersedes the previous one for its turn_order;
 *     end_of_turn = final), Termination, Error; word times in ms from stream start
 *   - client: UpdateConfiguration, ForceEndpoint, Terminate
 *   - an invalid key/funds problem closes with 1008 and a reason text
 */
import type { AdapterContext, AdapterEvent, SttAdapter } from '../streaming'
import type { SttStartOptions } from '../types'
import { STT_MODELS } from '@shared/llmModels'

export const ASSEMBLYAI_URL = 'wss://streaming.assemblyai.com/v3/ws'
/** AssemblyAI's model for note-takers / ambient transcription (vs. its voice-agent model). */
export const ASSEMBLYAI_MODEL = STT_MODELS.assemblyai.id
const MAX_KEYTERMS = 100

interface TurnWord {
  start?: number
  end?: number
}

export class AssemblyAiAdapter implements SttAdapter {
  readonly name = 'AssemblyAI'
  /** No inactivity_timeout is set, so no KeepAlive is required; pings keep proxies happy. */
  readonly keepAlive = { kind: 'ping', everyMs: 30_000 } as const
  readonly silenceOnReady = false
  readonly minFrameMs = 50
  private options: SttStartOptions | null = null
  /** Text of the last Error message: AssemblyAI then closes with "See Error message for details." */
  private lastError = ''

  url(_opts: SttStartOptions, baseUrl = ASSEMBLYAI_URL): string {
    const url = new URL(baseUrl)
    url.searchParams.set('speech_model', ASSEMBLYAI_MODEL)
    url.searchParams.set('sample_rate', '16000')
    url.searchParams.set('encoding', 'pcm_s16le')
    if (_opts.language === 'multi') url.searchParams.set('language_detection', 'true')
    return url.toString()
  }

  headers(apiKey: string): Record<string, string> {
    return { Authorization: apiKey }
  }

  /** Wait for Begin before sending audio. */
  onOpen(opts: SttStartOptions): boolean {
    this.options = opts
    this.lastError = ''
    return false
  }

  encodeAudio(pcm: Int16Array): Buffer {
    return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  }

  handleMessage(raw: string, ctx: AdapterContext): AdapterEvent[] {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return []
    }
    switch (msg['type']) {
      case 'Begin': {
        // Vocabulary and language go in UpdateConfiguration (documented JSON arrays).
        const update: Record<string, unknown> = { type: 'UpdateConfiguration' }
        const terms = (this.options?.keywords ?? [])
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, MAX_KEYTERMS)
        if (terms.length) update['keyterms_prompt'] = terms
        const language = this.options?.language
        // Streaming code-switches by default; Hinglish steers it to English + Hindi.
        if (language === 'hinglish') update['language_codes'] = ['en', 'hi']
        else if (language && language !== 'multi') update['language_codes'] = [language]
        if (Object.keys(update).length > 1) ctx.send(JSON.stringify(update))
        return [{ type: 'ready' }]
      }
      case 'Turn': {
        const words = Array.isArray(msg['words']) ? (msg['words'] as TurnWord[]) : []
        const first = words[0]?.start
        const last = words.at(-1)?.end
        const start = typeof first === 'number' ? first / 1000 : undefined
        const end = typeof last === 'number' ? last / 1000 : undefined
        const transcript = typeof msg['transcript'] === 'string' ? msg['transcript'].trim() : ''
        if (msg['end_of_turn'] === true) {
          const utterance =
            typeof msg['utterance'] === 'string' && msg['utterance']
              ? msg['utterance'].trim()
              : transcript
          return [{ type: 'final', text: utterance, start, end, endOfUtterance: true }]
        }
        return transcript ? [{ type: 'partial', text: transcript, start, end }] : []
      }
      case 'Termination':
        return [{ type: 'ended' }]
      case 'Error': {
        const text = typeof msg['error'] === 'string' ? msg['error'] : 'unknown error'
        this.lastError = text
        return [{ type: 'error', message: `AssemblyAI: ${text}`, fatal: false }]
      }
      default:
        return []
    }
  }

  flush(ctx: AdapterContext): void {
    ctx.send(JSON.stringify({ type: 'ForceEndpoint' }))
  }

  /** Terminate: AssemblyAI sends the last Turn, then Termination, then closes. */
  requestClose(ctx: AdapterContext): boolean {
    ctx.send(JSON.stringify({ type: 'Terminate' }))
    return false
  }

  describeClose(code: number, closeReason: string): { message: string; fatal: boolean } {
    const reason =
      /see error message/i.test(closeReason) && this.lastError ? this.lastError : closeReason
    if (code === 1008) {
      // Only "Too many concurrent sessions" is worth retrying; the rest needs the user.
      const retryable = /too many concurrent/i.test(reason)
      const hint = /invalid api key|missing authorization/i.test(reason)
        ? ' Check it in Settings > API keys.'
        : ''
      return { message: `AssemblyAI: ${reason || 'unauthorized'}.${hint}`, fatal: !retryable }
    }
    if (code === 1006) return { message: 'Lost the connection to AssemblyAI', fatal: false }
    return {
      message: `AssemblyAI connection closed (${code}${reason ? `: ${reason}` : ''})`,
      fatal: false
    }
  }

  describeHttpError(status: number): { message: string; fatal: boolean } {
    if (status === 401 || status === 403) {
      return {
        message: `AssemblyAI rejected the API key (HTTP ${status}). Check it in Settings > API keys.`,
        fatal: true
      }
    }
    if (status === 410)
      return {
        message: 'AssemblyAI: this streaming API version is retired (HTTP 410)',
        fatal: true
      }
    return { message: `AssemblyAI refused the connection (HTTP ${status})`, fatal: false }
  }
}
