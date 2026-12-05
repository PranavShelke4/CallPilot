/**
 * Saying the interviewer's lines out loud: OpenAI text-to-speech (main fetches the MP3) or the
 * system's voices (speechSynthesis, offline). If an OpenAI voice fails, the system voice says it.
 */
import { parseVoice, speechChunks, type OpenAiVoice } from '@shared/practice'
import { bridge } from '../lib/bridge'

/** The system's voices (they load asynchronously the first time). */
export function systemVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof speechSynthesis === 'undefined') return Promise.resolve([])
  const now = speechSynthesis.getVoices()
  if (now.length) return Promise.resolve(now)
  return new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices())
    speechSynthesis.addEventListener('voiceschanged', done, { once: true })
    setTimeout(done, 1500)
  })
}

function aborted(): Error {
  return new DOMException('Stopped', 'AbortError')
}

async function speakSystem(text: string, name: string, signal: AbortSignal): Promise<void> {
  if (typeof speechSynthesis === 'undefined') throw new Error('No system voices are available.')
  const voices = await systemVoices()
  const voice =
    voices.find((v) => v.name === name) ??
    voices.find((v) => v.default && v.lang.startsWith('en')) ??
    voices.find((v) => v.lang.startsWith('en')) ??
    voices[0]
  speechSynthesis.cancel()
  for (const chunk of speechChunks(text)) {
    if (signal.aborted) throw aborted()
    await new Promise<void>((resolve, reject) => {
      const u = new SpeechSynthesisUtterance(chunk)
      if (voice) u.voice = voice
      u.rate = 1
      const stop = () => {
        speechSynthesis.cancel()
        reject(aborted())
      }
      signal.addEventListener('abort', stop, { once: true })
      u.onend = () => {
        signal.removeEventListener('abort', stop)
        resolve()
      }
      u.onerror = (e) => {
        signal.removeEventListener('abort', stop)
        if (e.error === 'interrupted' || e.error === 'canceled') reject(aborted())
        else reject(new Error(`The system voice failed (${e.error}).`))
      }
      speechSynthesis.speak(u)
    })
  }
}

async function speakOpenAi(text: string, voice: OpenAiVoice, signal: AbortSignal): Promise<void> {
  const bytes = await bridge().invoke('practice:speak', { text, voice })
  if (signal.aborted) throw aborted()
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/mpeg' }))
  const audio = new Audio(url)
  try {
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        audio.pause()
        reject(aborted())
      }
      signal.addEventListener('abort', stop, { once: true })
      audio.onended = () => {
        signal.removeEventListener('abort', stop)
        resolve()
      }
      audio.onerror = () => {
        signal.removeEventListener('abort', stop)
        reject(new Error('The audio couldn’t be played.'))
      }
      audio.play().catch(reject)
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Says `text` with the chosen voice. Resolves when it's done; rejects with an AbortError when
 * stopped. `onFallback` hears why an OpenAI voice wasn't used.
 */
export async function speak(
  text: string,
  setting: string,
  hasOpenAi: boolean,
  signal: AbortSignal,
  onFallback?: (reason: string) => void
): Promise<void> {
  const choice = parseVoice(setting)
  const openai: OpenAiVoice | null =
    choice.kind === 'openai' ? choice.name : choice.kind === 'auto' && hasOpenAi ? 'alloy' : null
  if (openai) {
    try {
      await speakOpenAi(text, openai, signal)
      return
    } catch (error) {
      if (signal.aborted) throw aborted()
      onFallback?.(error instanceof Error ? error.message : String(error))
    }
  }
  await speakSystem(text, choice.kind === 'system' ? choice.name : '', signal)
}
