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
  failoverOrder,
  primarySttProvider,
  STT_PROVIDER_INFO,
  turnTimings,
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
  onVoiceFrame,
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
import { SttSession } from './session'
import type { SttEvents, SttStatus } from './types'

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

/**
 * A finished line that didn't come from speech-to-text (Practice: the AI interviewer's
 * question, as "Them"). It's saved and shown like any line, and its end of turn reaches the
 * answer pipeline, so live suggestions work while practising.
 */
export function addSpokenLine(speaker: Speaker, text: string, start: number, end: number): void {
  manager.handleFinal(speaker, { text, start, end, confidence: 1, endOfUtterance: true })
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

const providerStatus = new Map<AudioSource, SttStatus['state']>()
/** The running session (null when not transcribing): connections, turn detection, failover. */
let session: SttSession | null = null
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

const cloudMode = () => getSettings().cloudMode === 'cloud'

/** Dev only: CALLPILOT_STT_URL=ws://... points the selected provider at a local server. */
function devDeps(id: SttProviderId): StreamingDeps {
  const url = app.isPackaged ? undefined : process.env['CALLPILOT_STT_URL']
  return {
    ...(url ? { baseUrl: url } : {}),
    ...(cloudMode()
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

/** Reads a provider's key. Throws a readable error if it can't be decrypted. */
function keyFor(id: SttProviderId): string | null {
  return getApiKey(STT_PROVIDER_INFO[id].key)
}

/** Whether a provider can run now: CallPilot cloud, or its key is saved. */
function available(id: SttProviderId): boolean {
  if (cloudMode()) return true
  try {
    return !!keyFor(id)
  } catch {
    return false
  }
}

/** Results and turn events from the session, into the TurnManager. */
function deliver<E extends keyof SttEvents>(
  source: AudioSource,
  event: E,
  payload: SttEvents[E]
): void {
  const speaker = SPEAKER[source]
  switch (event) {
    case 'partial':
      manager.handlePartial(speaker, payload as SttEvents['partial'])
      break
    case 'final':
      manager.handleFinal(speaker, payload as SttEvents['final'])
      break
    case 'startOfTurn':
      manager.handleStartOfTurn(speaker, payload as SttEvents['startOfTurn'])
      break
    case 'eagerEndOfTurn':
      manager.handleEagerEndOfTurn(speaker, payload as SttEvents['eagerEndOfTurn'])
      break
    case 'turnResumed':
      manager.handleTurnResumed(speaker)
      break
    case 'endOfTurn': {
      const t = payload as SttEvents['endOfTurn']
      if (source === 'system') {
        const id = currentSession().id
        markAt('speech_end', id, t.speechEnd)
        markAt('eot_received', id, t.eotReceivedAt)
      }
      manager.handleEndOfTurn(speaker, t)
      break
    }
    case 'status': {
      const s = payload as SttEvents['status']
      providerStatus.set(source, s.state)
      reportSttReconnecting(source, s.state === 'reconnecting')
      refreshStatus()
      break
    }
    case 'error':
      break // the engine logs and retries; the session handles failover
  }
}

/** Every provider failed for good: halt until listening restarts. */
function halt(message: string): void {
  if (!active) return
  active = false
  log.warn(`Transcription stopped: ${message}`)
  setStatus({ state: 'error', message })
  fatalListener(message)
  void stopProviders()
}

function createSession(chain: SttProviderId[]): SttSession {
  return new SttSession({
    chain,
    createProvider: (id) =>
      createSttProvider(id, cloudMode() ? 'cloud' : (keyFor(id) ?? ''), devDeps(id)),
    startOptions: (source) => {
      const language = getSettings().transcriptionLanguage
      const keywords = effectiveVocabulary()
      log.info(
        `Transcribing ${source} with ${STT_PROVIDER_INFO[session?.providerId ?? chain[0]!].label} ` +
          `(${language}, ${keywords.length} vocabulary terms)`
      )
      return { language, keywords, source, turnSensitivity: getSettings().turnSensitivity }
    },
    timings: () => turnTimings(getSettings().turnSensitivity),
    sink: {
      event: deliver,
      failover: ({ from, to, reason }) => {
        providerStatus.clear()
        sendToOverlay(IpcChannels.events.OverlayToast, {
          text: `Transcription switched to ${STT_PROVIDER_INFO[to].label}: ${STT_PROVIDER_INFO[from].label} ${reason}`,
          tone: 'warning'
        })
        if (TURN_PROVIDERS.includes(to)) openWarm()
      },
      exhausted: halt
    },
    log: { info: (m) => log.info(m), warn: (m) => log.warn(m) }
  })
}

onSpeechChunk((chunk) => {
  if (!active) return
  // chunk.timestamp is when the chunk ended; the provider wants its start.
  session?.push(chunk.source, chunk.pcm, chunk.timestamp - AUDIO_CHUNK_MS)
})

onVoiceFrame((source, voiced, at) => {
  if (active) session?.frame(source, voiced, at)
})

onVoiceActivity((source, event) => {
  // The voice gate closed: ask for the final result now rather than waiting.
  if (active && event.type === 'speech-end') session?.flush(source)
})

/** Bumped by every start: a stop that finishes after a newer start leaves that one alone. */
let runGeneration = 0

async function stopProviders(): Promise<boolean> {
  const generation = runGeneration
  const stopping = session?.stop()
  session = null
  providerStatus.clear()
  for (const source of AUDIO_SOURCES) reportSttReconnecting(source, false)
  await stopping
  if (generation !== runGeneration) return false // restarted meanwhile
  manager.closeAll()
  return true
}

/** Start transcribing (called when listening starts). */
export function startTranscription(): void {
  if (active) return
  runGeneration++
  const settings = getSettings()
  const primary = primarySttProvider(settings)
  const label = STT_PROVIDER_INFO[primary].label
  if (!cloudMode()) {
    // CallPilot cloud fetches credentials per connection (see devDeps); otherwise the
    // primary provider's key must be there.
    let key: string | null
    try {
      key = keyFor(primary)
    } catch (error) {
      const message = (error as Error).message
      setStatus({ state: 'error', message })
      fatalListener(message)
      return
    }
    if (!key) {
      log.info(`No ${label} API key: transcription is off`)
      setStatus({ state: 'off', reason: 'no-key', provider: label })
      return
    }
  }
  const chain = failoverOrder(primary, settings.transcriptionLanguage, available)
  log.info(`Speech-to-text: ${chain.map((id) => STT_PROVIDER_INFO[id].label).join(' → ')}`)
  session = createSession(chain)
  active = true
  setStatus({ state: 'connecting' })
  openWarm()
}

/**
 * Turn-detecting providers: open each capturing source's socket now (keep-alive holds it
 * open between turns) instead of on the first speech.
 */
function openWarm(): void {
  if (!active || !session || !TURN_PROVIDERS.includes(session.providerId)) return
  const states = getSourceStates()
  if (states.system !== 'muted') session.ensure('system')
  if (getSettings().captureMic && states.mic !== 'muted') session.ensure('mic')
}

/** Stop transcribing; pending results are flushed into the transcript first. */
export async function stopTranscription(): Promise<void> {
  active = false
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
export function effectiveVocabulary(): string[] {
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
  if (!active || !session || session.openSources.length === 0) return // used on next connect
  const vocabulary = effectiveVocabulary()
  if (session.updateKeywords(vocabulary)) {
    log.info(`${reason}; ${vocabulary.length} terms sent live`)
  } else void restartTranscription(reason)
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
  await stopProviders()
  startTranscription()
}

onSettingsChanged((next, previous) => {
  const provider = primarySttProvider(next)
  if (provider !== primarySttProvider(previous)) {
    void restartTranscription(`Speech-to-text switched to ${STT_PROVIDER_INFO[provider].label}`)
  } else if (next.transcriptionLanguage !== previous.transcriptionLanguage) {
    void restartTranscription('Transcription settings changed')
  } else if (next.vocabulary.join('\n') !== previous.vocabulary.join('\n')) {
    applyVocabulary('Vocabulary changed')
  }
  if (next.turnSensitivity !== previous.turnSensitivity) {
    session?.setTurnSensitivity(next.turnSensitivity, turnTimings(next.turnSensitivity))
  }
})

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
  const id = primarySttProvider(getSettings())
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
  const provider = createSttProvider(id, key, devDeps(id))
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
