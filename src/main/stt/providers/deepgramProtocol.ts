/**
 * Deepgram live streaming (v1/listen) protocol: URL building and server messages.
 * Reference: https://developers.deepgram.com/reference/speech-to-text/listen-streaming
 */
import { STT_MODELS } from '@shared/llmModels'

export const DEEPGRAM_LISTEN_URL = 'wss://api.deepgram.com/v1/listen'

/** Nova-3 is Deepgram's recommended model for meetings (Flux targets voice agents). */
export const DEEPGRAM_MODEL = STT_MODELS.deepgram.id

/** Keyterm prompting allows up to 500 tokens per request; stay well under it. */
export const MAX_KEYTERMS = 100
const MAX_KEYTERM_CHARS = 1500 // ~375 tokens at ~4 chars/token

export interface ListenParams {
  language: string
  keyterms: string[]
  sampleRate: number
  /**
   * Keep "um" / "uh" (English only; the speaking coach counts them). Used for the mic, so
   * Them's transcript (and the prompts) stay clean.
   */
  fillerWords?: boolean | undefined
}

/** Cleans vocabulary into valid keyterms: trimmed, no commas/semicolons, unique, capped. */
export function toKeyterms(words: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  let chars = 0
  for (const raw of words) {
    const term = raw.replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim()
    const key = term.toLowerCase()
    if (!term || seen.has(key)) continue
    if (out.length >= MAX_KEYTERMS || chars + term.length > MAX_KEYTERM_CHARS) break
    seen.add(key)
    out.push(term)
    chars += term.length
  }
  return out
}

export function buildListenUrl(params: ListenParams, base = DEEPGRAM_LISTEN_URL): string {
  const url = new URL(base)
  const q = url.searchParams
  // Hinglish: multilingual code-switching (Hindi is in Nova-3's multi set), hinted to en + hi.
  const hinglish = params.language === 'hinglish'
  const multi = hinglish || params.language === 'multi'
  q.set('model', DEEPGRAM_MODEL)
  q.set('language', multi ? 'multi' : params.language)
  if (hinglish) {
    q.append('language_hint', 'en')
    q.append('language_hint', 'hi')
  }
  q.set('encoding', 'linear16')
  q.set('sample_rate', String(params.sampleRate))
  q.set('channels', '1')
  q.set('interim_results', 'true')
  q.set('smart_format', 'true')
  if (params.fillerWords && !multi) q.set('filler_words', 'true')
  // ms of silence that ends an utterance (speech_final); Deepgram recommends 100 for
  // code-switching. Turns are decided by our TurnDetector either way.
  q.set('endpointing', multi ? '100' : '300')
  q.set('utterance_end_ms', '1000') // fallback end-of-utterance from word timings
  q.set('vad_events', 'true')
  for (const term of toKeyterms(params.keyterms)) q.append('keyterm', term)
  return url.toString()
}

export const KEEP_ALIVE = JSON.stringify({ type: 'KeepAlive' })
export const FINALIZE = JSON.stringify({ type: 'Finalize' })
export const CLOSE_STREAM = JSON.stringify({ type: 'CloseStream' })

export type DeepgramMessage =
  | {
      type: 'Results'
      transcript: string
      confidence: number
      /** Stream seconds (relative to this connection). */
      start: number
      end: number
      isFinal: boolean
      speechFinal: boolean
    }
  | { type: 'UtteranceEnd'; lastWordEnd: number }
  | { type: 'SpeechStarted'; timestamp: number }
  | { type: 'Metadata'; requestId: string }
  | { type: 'Error'; description: string }
  | { type: 'Unknown' }

const num = (v: unknown, fallback = 0) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback
const str = (v: unknown) => (typeof v === 'string' ? v : '')

export function parseDeepgramMessage(raw: string): DeepgramMessage {
  let data: Record<string, unknown>
  try {
    data = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return { type: 'Unknown' }
  }
  switch (data['type']) {
    case 'Results': {
      const channel = data['channel'] as { alternatives?: Record<string, unknown>[] } | undefined
      const alt = channel?.alternatives?.[0] ?? {}
      const start = num(data['start'])
      return {
        type: 'Results',
        transcript: str(alt['transcript']).trim(),
        confidence: num(alt['confidence']),
        start,
        end: start + num(data['duration']),
        isFinal: data['is_final'] === true,
        speechFinal: data['speech_final'] === true
      }
    }
    case 'UtteranceEnd':
      return { type: 'UtteranceEnd', lastWordEnd: num(data['last_word_end']) }
    case 'SpeechStarted':
      return { type: 'SpeechStarted', timestamp: num(data['timestamp']) }
    case 'Metadata':
      return { type: 'Metadata', requestId: str(data['request_id']) }
    case 'Error':
      return { type: 'Error', description: str(data['description']) || str(data['message']) }
    default:
      return { type: 'Unknown' }
  }
}
