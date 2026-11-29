/**
 * Live transcription: speech chunks (silence already removed by the voice gate) go to
 * one speech-to-text connection per source, and the results are merged into a single
 * transcript ("Them" = system audio, "Me" = mic) that streams to the overlay.
 *
 * A source's connection opens on its first speech, so a muted or disabled mic never
 * opens one. Needs a Deepgram API key (Settings > API keys).
 */
import { app } from 'electron'
import type { AudioSource } from '@shared/audio'
import { IpcChannels } from '@shared/ipc'
import type { Speaker, TranscriptSegment, TranscriptionStatus } from '@shared/transcript'
import { onSpeechChunk, onVoiceActivity } from '../audio'
import { getApiKey } from '../keys'
import { createLogger } from '../logger'
import { getSettings, onSettingsChanged } from '../settings'
import { sendToOverlay } from '../windows'
import { DeepgramProvider } from './deepgram/provider'
import { TranscriptManager } from './transcript'
import type { SttProvider, SttStatus } from './types'

export { CONTEXT_TOKENS, estimateTokens } from './transcript'

const log = createLogger('stt')

const SPEAKER: Record<AudioSource, Speaker> = { system: 'them', mic: 'me' }

const manager = new TranscriptManager((update) =>
  sendToOverlay(IpcChannels.events.TranscriptUpdate, update)
)

const providers = new Map<AudioSource, SttProvider>()
const providerStatus = new Map<AudioSource, SttStatus['state']>()
let apiKey: string | null = null
let active = false
let status: TranscriptionStatus = { state: 'off', reason: 'not-listening' }
let fatalListener: (message: string) => void = () => {}

function setStatus(next: TranscriptionStatus): void {
  status = next
  sendToOverlay(IpcChannels.events.TranscriptStatus, next)
}

/** Combined status of the open connections. */
function refreshStatus(): void {
  if (!active || status.state === 'error') return
  const states = [...providerStatus.values()]
  if (states.includes('reconnecting')) setStatus({ state: 'reconnecting' })
  else if (states.includes('open')) setStatus({ state: 'live' })
  else setStatus({ state: 'connecting' })
}

/** Called when transcription gives up (e.g. invalid key), for the tray/status. */
export function setTranscriptionFatalListener(listener: (message: string) => void): void {
  fatalListener = listener
}

function devDeepgramUrl(): string | undefined {
  return app.isPackaged ? undefined : process.env['CALLPILOT_DEEPGRAM_URL']
}

function providerFor(source: AudioSource): SttProvider | null {
  const existing = providers.get(source)
  if (existing) return existing
  if (!apiKey) return null

  const provider = new DeepgramProvider(apiKey, {
    // Dev only: point at a local fake server for testing (CALLPILOT_DEEPGRAM_URL=ws://...).
    ...(devDeepgramUrl() ? { baseUrl: devDeepgramUrl()! } : {}),
    log: { info: (m) => log.info(m), warn: (m) => log.warn(m) }
  })
  const speaker = SPEAKER[source]
  provider.on('partial', (p) => manager.handlePartial(speaker, p))
  provider.on('final', (f) => manager.handleFinal(speaker, f))
  provider.on('status', (s) => {
    providerStatus.set(source, s.state)
    refreshStatus()
  })
  provider.on('error', (e) => {
    if (!e.fatal) return // the provider logs and retries on its own
    if (!active) return // already halted by the other source
    // Halt until listening restarts: otherwise the next speech chunk would open a new
    // connection and hit the same error again.
    active = false
    apiKey = null
    log.warn(`Transcription stopped: ${e.message}`)
    setStatus({ state: 'error', message: e.message })
    fatalListener(e.message)
    void stopProviders()
  })
  providers.set(source, provider)

  const { transcriptionLanguage, vocabulary } = getSettings()
  void provider.start({ language: transcriptionLanguage, keywords: vocabulary, source })
  log.info(
    `Transcribing ${source} (${transcriptionLanguage}, ${vocabulary.length} vocabulary terms)`
  )
  return provider
}

onSpeechChunk((chunk) => {
  if (!active) return
  // chunk.timestamp is when the chunk ended; the provider wants its start.
  providerFor(chunk.source)?.pushAudio(chunk.pcm, chunk.timestamp - 100)
})

onVoiceActivity((source, event) => {
  // The voice gate closed: ask for the final result now rather than waiting.
  if (active && event.type === 'speech-end') providers.get(source)?.flush?.()
})

async function stopProviders(): Promise<void> {
  const stopping = [...providers.values()].map((p) => p.stop().catch(() => {}))
  providers.clear()
  providerStatus.clear()
  await Promise.all(stopping)
  manager.closeAll()
}

/** Start transcribing (called when listening starts). */
export function startTranscription(): void {
  if (active) return
  try {
    apiKey = getApiKey('deepgram')
  } catch (error) {
    apiKey = null
    const message = (error as Error).message
    setStatus({ state: 'error', message })
    fatalListener(message)
    return
  }
  if (!apiKey) {
    log.info('No Deepgram API key: transcription is off')
    setStatus({ state: 'off', reason: 'no-key' })
    return
  }
  active = true
  setStatus({ state: 'connecting' })
}

/** Stop transcribing; pending results are flushed into the transcript first. */
export async function stopTranscription(): Promise<void> {
  const wasActive = active
  active = false
  apiKey = null
  await stopProviders()
  if (wasActive || status.state !== 'off') setStatus({ state: 'off', reason: 'not-listening' })
}

/** New session: clear the transcript. */
export function resetTranscript(sessionId: string): void {
  manager.reset(sessionId)
}

export function getTranscriptSnapshot(): {
  segments: TranscriptSegment[]
  status: TranscriptionStatus
} {
  return { segments: manager.getSegments(), status }
}

/** The most recent ~4,000 tokens of transcript, for LLM context. */
export function getTranscriptContext(maxTokens?: number): string {
  return manager.getContext(maxTokens)
}

/** The full transcript of the current session. */
export function getSessionTranscript(): { startedAt: number; segments: TranscriptSegment[] } {
  return manager.getSessionRecord()
}

// Language or vocabulary changed mid-session: reconnect with the new settings (the
// connections reopen on the next speech).
onSettingsChanged((next, previous) => {
  const changed =
    next.transcriptionLanguage !== previous.transcriptionLanguage ||
    next.vocabulary.join('\n') !== previous.vocabulary.join('\n')
  if (changed && active) {
    log.info('Transcription settings changed; reconnecting')
    void stopProviders()
  }
})
