/**
 * Live transcription: speech chunks (silence already removed by the voice gate) go to
 * one speech-to-text connection per source, and the results are merged into a single
 * transcript ("Them" = system audio, "Me" = mic) that streams to the overlay.
 *
 * The provider (Deepgram Nova-3 or Flux, AssemblyAI, Speechmatics or OpenAI) is chosen in
 * Settings and can change while listening: the old connections close and new ones open.
 * Most providers open a source's connection on its first speech, so a muted or disabled mic
 * never opens one. Providers with turn detection (Flux) open both sockets as soon as
 * listening starts (warm), so the first words of a turn aren't held up by a handshake.
 *
 * The TurnManager (transcript.ts) turns the results into an ordered transcript of turns and
 * reports the turn lifecycle (onTurn). For Them's turns, Flux's end of turn is marked for
 * latency: speech_end (last word's end) and eot_received.
 */
import { broadcast } from '../ipc/streams'
import { app, type WebContents } from 'electron'
import { AUDIO_CHUNK_MS, AUDIO_SOURCES, type AudioSource } from '@shared/audio'
import { IpcChannels } from '@shared/ipc'
import {
  STT_PROVIDER_INFO,
  TURN_PROVIDERS,
  type SttProviderId,
  type SttTestResult
} from '@shared/stt'
import type {
  Speaker,
  TranscriptSegment,
  TranscriptUpdate,
  TranscriptionStatus,
  Turn,
  TurnEvent
} from '@shared/transcript'
import {
  getSourceStates,
  onAudioChunk,
  onSpeechChunk,
  reportSttReconnecting,
  onVoiceActivity,
  startTestCapture,
  stopTestCapture
} from '../audio'
import { sendEvent } from '../ipc/events'
import { markAt } from '../latency'
import { currentSession } from '../sessions'
import { getApiKey } from '../keys'
import { createLogger } from '../logger'
import { getSettings, onSettingsChanged } from '../settings'
import { sendToOverlay } from '../windows'
import { cloud, CloudError } from '../cloud'
import { createSttProvider } from './providers'
import { FatalCredentialsError, type StreamingDeps } from './streaming'
import { CONTEXT_TURNS, TurnManager } from './transcript'
import type { SttProvider, SttStatus } from './types'

export { CONTEXT_TOKENS, CONTEXT_TURNS, estimateTokens } from './transcript'

const log = createLogger('stt')

const SPEAKER: Record<AudioSource, Speaker> = { system: 'them', mic: 'me' }

const updateListeners = new Set<(update: TranscriptUpdate) => void>()

const manager = new TurnManager((update) => {
  broadcast('transcript', update)
  for (const listener of updateListeners) listener(update)
})

/** Turn lifecycle (start, eager end, resumed, end) for both speakers. */
export function onTurn(listener: (event: TurnEvent) => void): () => void {
  return manager.onTurn(listener)
}

/** The rolling LLM context window: the last ~6 turns, in order. */
export function getRecentTurns(count = CONTEXT_TURNS): Turn[] {
  return manager.getRecentTurns(count)
}

/** Runs `listener` for every transcript update (both speakers, partial and final). */
export function onTranscriptUpdate(listener: (update: TranscriptUpdate) => void): () => void {
  updateListeners.add(listener)
  return () => updateListeners.delete(listener)
}

const providers = new Map<AudioSource, SttProvider>()
const providerStatus = new Map<AudioSource, SttStatus['state']>()
// Read when transcription starts (not at import: settings must not load before the data
// folder is pinned).
let providerId: SttProviderId = 'deepgram'
let apiKey: string | null = null
let active = false
let status: TranscriptionStatus = { state: 'off', reason: 'not-listening' }
let fatalListener: (message: string) => void = () => {}

function setStatus(next: TranscriptionStatus): void {
  status = next
  sendToOverlay(IpcChannels.events.TranscriptStatus, next)
}

/** Listening is on (transcribing, or stopped by an error / missing key while listening). */
function listening(): boolean {
  return !(status.state === 'off' && status.reason === 'not-listening')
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

/** Dev only: CALLPILOT_STT_URL=ws://... points the selected provider at a local server. */
function devDeps(): StreamingDeps {
  const url = app.isPackaged ? undefined : process.env['CALLPILOT_STT_URL']
  const id = providerId
  return {
    ...(url ? { baseUrl: url } : {}),
    ...(getSettings().cloudMode === 'cloud'
      ? {
          credentials: () =>
            cloud
              // Flux uses a Deepgram token; the cloud's relay only speaks Deepgram v1.
              .sttCredentials(id === 'deepgram-flux' ? 'deepgram' : id)
              .then((credentials) => {
                if (id === 'deepgram-flux' && credentials.baseUrl) {
                  throw new Error('CallPilot cloud could not issue a Deepgram token for Flux')
                }
                return credentials
              })
              .catch((error: unknown) => {
                // Out of credits or signed out: retrying won't help.
                if (error instanceof CloudError && (error.status === 401 || error.status === 402)) {
                  throw new FatalCredentialsError(error.message)
                }
                throw error
              })
        }
      : {}),
    log: { info: (m) => log.info(m), warn: (m) => log.warn(m) }
  }
}

/** Reads the selected provider's key. Throws a readable error if it can't be decrypted. */
function keyFor(id: SttProviderId): string | null {
  return getApiKey(STT_PROVIDER_INFO[id].key)
}

function providerFor(source: AudioSource): SttProvider | null {
  const existing = providers.get(source)
  if (existing) return existing
  if (!apiKey) return null

  const provider = createSttProvider(providerId, apiKey, devDeps())
  const speaker = SPEAKER[source]
  provider.on('partial', (p) => manager.handlePartial(speaker, p))
  provider.on('final', (f) => manager.handleFinal(speaker, f))
  provider.on('startOfTurn', (t) => manager.handleStartOfTurn(speaker, t))
  provider.on('eagerEndOfTurn', (t) => manager.handleEagerEndOfTurn(speaker, t))
  provider.on('turnResumed', () => manager.handleTurnResumed(speaker))
  provider.on('endOfTurn', (t) => {
    if (source === 'system') {
      const session = currentSession().id
      markAt('speech_end', session, t.speechEnd)
      markAt('eot_received', session, t.eotReceivedAt)
    }
    manager.handleEndOfTurn(speaker, t)
  })
  provider.on('status', (s) => {
    providerStatus.set(source, s.state)
    reportSttReconnecting(source, s.state === 'reconnecting')
    refreshStatus()
  })
  provider.on('error', (e) => {
    if (!e.fatal) return // the engine logs and retries on its own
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

  const { transcriptionLanguage } = getSettings()
  const vocabulary = effectiveVocabulary()
  if (providerId === 'deepgram-flux' && !transcriptionLanguage.startsWith('en')) {
    log.warn(`Deepgram Flux is English-only; transcribing ${source} as English`)
  }
  void provider.start({ language: transcriptionLanguage, keywords: vocabulary, source })
  log.info(
    `Transcribing ${source} with ${STT_PROVIDER_INFO[providerId].label} ` +
      `(${transcriptionLanguage}, ${vocabulary.length} vocabulary terms)`
  )
  return provider
}

onSpeechChunk((chunk) => {
  if (!active) return
  // chunk.timestamp is when the chunk ended; the provider wants its start.
  providerFor(chunk.source)?.pushAudio(chunk.pcm, chunk.timestamp - AUDIO_CHUNK_MS)
})

onVoiceActivity((source, event) => {
  // The voice gate closed: ask for the final result now rather than waiting.
  if (active && event.type === 'speech-end') providers.get(source)?.flush?.()
})

/** Bumped by every start: a stop that finishes after a newer start leaves that one alone. */
let runGeneration = 0

async function stopProviders(): Promise<boolean> {
  const generation = runGeneration
  const stopping = [...providers.values()].map((p) => p.stop().catch(() => {}))
  providers.clear()
  providerStatus.clear()
  for (const source of AUDIO_SOURCES) reportSttReconnecting(source, false)
  await Promise.all(stopping)
  if (generation !== runGeneration) return false // restarted meanwhile
  manager.closeAll()
  return true
}

/** Start transcribing (called when listening starts). */
export function startTranscription(): void {
  if (active) return
  runGeneration++
  providerId = getSettings().sttProvider
  const label = STT_PROVIDER_INFO[providerId].label
  if (getSettings().cloudMode === 'cloud') {
    // CallPilot cloud: credentials are fetched per connection (see devDeps).
    apiKey = 'cloud'
    active = true
    setStatus({ state: 'connecting' })
    openWarm()
    return
  }
  try {
    apiKey = keyFor(providerId)
  } catch (error) {
    apiKey = null
    const message = (error as Error).message
    setStatus({ state: 'error', message })
    fatalListener(message)
    return
  }
  if (!apiKey) {
    log.info(`No ${label} API key: transcription is off`)
    setStatus({ state: 'off', reason: 'no-key', provider: label })
    return
  }
  active = true
  setStatus({ state: 'connecting' })
  openWarm()
}

/**
 * Turn-detecting providers: open each capturing source's socket now (keep-alive holds it
 * open between turns) instead of on the first speech.
 */
function openWarm(): void {
  if (!active || !TURN_PROVIDERS.includes(providerId)) return
  const states = getSourceStates()
  if (states.system !== 'muted') providerFor('system')
  if (getSettings().captureMic && states.mic !== 'muted') providerFor('mic')
}

/** Stop transcribing; pending results are flushed into the transcript first. */
export async function stopTranscription(): Promise<void> {
  active = false
  apiKey = null
  // Restarted while the old sockets were closing (up to 3 s): don't close the new session's
  // segments or overwrite its status.
  if (!(await stopProviders())) return
  if (listening()) setStatus({ state: 'off', reason: 'not-listening' })
}

/** Terms from the user's documents (names, products, technical terms), added to the vocabulary. */
let documentTerms: string[] = []
/** Terms from the session's prep pack (company, role, interviewers, JD keywords). */
let prepTerms: string[] = []

/** The user's vocabulary first, then prep pack terms, then document terms; up to 100. */
function effectiveVocabulary(): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const term of [...getSettings().vocabulary, ...prepTerms, ...documentTerms]) {
    const t = term.trim()
    if (!t || seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase())
    out.push(t)
  }
  return out.slice(0, 100)
}

/**
 * The vocabulary changed while listening: providers that can take it live (Flux Configure)
 * do; any other open connection reconnects so it picks the terms up.
 */
function applyVocabulary(reason: string): void {
  if (!active || providers.size === 0) return // the next connection uses the new terms
  const vocabulary = effectiveVocabulary()
  const live = [...providers.values()].map((p) => p.updateKeywords?.(vocabulary) ?? false)
  if (live.every(Boolean)) log.info(`${reason}; ${vocabulary.length} terms sent live`)
  else void restartTranscription(reason)
}

/** Sets the document terms; providers pick them up while listening. */
export function setDocumentVocabulary(terms: string[]): void {
  if (terms.join('\n') === documentTerms.join('\n')) return
  documentTerms = terms
  applyVocabulary('Document vocabulary changed')
}

/** Sets the session's prep pack vocabulary (keyterm boosting); [] for an unplanned session. */
export function setPrepVocabulary(terms: string[]): void {
  if (terms.join('\n') === prepTerms.join('\n')) return
  prepTerms = terms
  applyVocabulary('Prep pack vocabulary changed')
}

/** Provider/language/vocabulary changed: reconnect with the new settings, no restart needed. */
async function restartTranscription(reason: string): Promise<void> {
  if (!listening()) return
  log.info(`${reason}; reconnecting`)
  active = false
  apiKey = null
  await stopProviders()
  startTranscription()
}

onSettingsChanged((next, previous) => {
  if (next.sttProvider !== previous.sttProvider) {
    void restartTranscription(
      `Speech-to-text switched to ${STT_PROVIDER_INFO[next.sttProvider].label}`
    )
  } else if (next.transcriptionLanguage !== previous.transcriptionLanguage) {
    void restartTranscription('Transcription settings changed')
  } else if (next.vocabulary.join('\n') !== previous.vocabulary.join('\n')) {
    applyVocabulary('Vocabulary changed')
  }
})

/** New session: clear the transcript. */
/** Dev only (mock transcript generator): feed text as if a provider had sent it. */
export function injectTranscript(
  speaker: 'them' | 'me',
  kind: 'partial' | 'final',
  text: string,
  start: number,
  end: number
): void {
  if (kind === 'partial') manager.handlePartial(speaker, { text, start, end, confidence: 0.95 })
  else manager.handleFinal(speaker, { text, start, end, confidence: 0.95, endOfUtterance: true })
}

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

// --- Settings > Test transcription -------------------------------------------------------

export const TEST_SECONDS = 10
let testRunning = false

/**
 * Records 10 s from the microphone, streams all of it (no voice gate) to the selected
 * provider and reports the transcript and latency: for every result, the delay between
 * the end of the audio it covers and its arrival.
 */
export async function runTranscriptionTest(progressTo?: WebContents): Promise<SttTestResult> {
  if (testRunning) throw new Error('A transcription test is already running.')
  if (listening()) throw new Error('Stop listening before running the test.')
  const id = getSettings().sttProvider
  const label = STT_PROVIDER_INFO[id].label
  const key = keyFor(id)
  if (!key) throw new Error(`Add a ${label} API key under API keys first.`)

  testRunning = true
  const startedAt = Date.now()
  const result: SttTestResult = {
    provider: id,
    seconds: 0,
    transcript: '',
    partials: 0,
    finals: 0,
    partialLatencyMs: null,
    finalLatencyMs: null,
    connectMs: null
  }
  const finals: string[] = []
  let partial = ''
  const partialDelays: number[] = []
  const finalDelays: number[] = []
  let fatal: string | null = null
  const provider = createSttProvider(id, key, devDeps())
  const average = (xs: number[]) =>
    xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null
  const liveText = () => [...finals, partial].filter(Boolean).join(' ')

  provider.on('status', (s) => {
    if (s.state === 'open' && result.connectMs === null) result.connectMs = Date.now() - startedAt
  })
  provider.on('partial', (p) => {
    result.partials++
    partialDelays.push(Math.max(0, Date.now() - p.end))
    partial = p.text
  })
  provider.on('final', (f) => {
    if (!f.text) return
    result.finals++
    finalDelays.push(Math.max(0, Date.now() - f.end))
    finals.push(f.text)
    partial = ''
  })
  provider.on('error', (e) => {
    if (e.fatal) fatal = e.message
    log.warn(`Transcription test: ${e.message}`)
  })

  let sentSamples = 0
  const unsubscribe = onAudioChunk((chunk) => {
    if (chunk.source !== 'mic') return
    provider.pushAudio(chunk.pcm, chunk.timestamp - AUDIO_CHUNK_MS)
    sentSamples += chunk.pcm.length
  })
  const progress = setInterval(() => {
    if (progressTo && !progressTo.isDestroyed()) {
      sendEvent(progressTo, IpcChannels.events.SttTestProgress, {
        elapsedMs: Math.min(Date.now() - startedAt, TEST_SECONDS * 1000),
        totalMs: TEST_SECONDS * 1000,
        text: liveText()
      })
    }
  }, 250)

  try {
    log.info(`Transcription test with ${label}`)
    await provider.start({
      language: getSettings().transcriptionLanguage,
      keywords: effectiveVocabulary(),
      source: 'mic'
    })
    startTestCapture('mic')
    const deadline = startedAt + TEST_SECONDS * 1000
    while (Date.now() < deadline && !fatal) {
      await new Promise((r) => setTimeout(r, 100))
    }
    stopTestCapture('mic')
    provider.flush?.()
    await provider.stop() // waits for the final results
  } catch (error) {
    fatal ??= (error as Error).message
  } finally {
    clearInterval(progress)
    unsubscribe()
    stopTestCapture('mic')
    testRunning = false
  }

  result.seconds = Math.round((sentSamples / 16_000) * 10) / 10
  result.transcript = liveText()
  result.partialLatencyMs = average(partialDelays)
  result.finalLatencyMs = average(finalDelays)
  if (fatal) result.error = fatal
  log.info(
    `Transcription test (${label}): ${result.finals} finals, partial ${result.partialLatencyMs ?? '-'} ms, ` +
      `final ${result.finalLatencyMs ?? '-'} ms${fatal ? `, error: ${fatal}` : ''}`
  )
  return result
}
