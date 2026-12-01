/**
 * Audio capture in the main process.
 *
 * The hidden audio worker captures two separate streams, 'system' (the other people,
 * "Them") and 'mic' (you, "Me"), and sends 40 ms PCM16 frames over the "audio:them" and
 * "audio:me" streams, plus levels every 50 ms over "audio:level". Per stream, this module:
 *   - starts/stops it and restarts it on failure with backoff (capture.ts)
 *   - forwards levels to the overlay meters
 *   - drops mic frames that only echo the speakers, and says so (echoGuard.ts)
 *   - runs voice activity detection, so only speech reaches speech-to-text (vad.ts)
 *   - optionally keeps the last 30 s for the debug recorder (ring.ts)
 *
 * Subscribe with onSpeechChunk() for speech-to-text (silence removed) or onAudioChunk()
 * for everything.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import {
  AUDIO_CHUNK_MS,
  AUDIO_SAMPLE_RATE,
  AUDIO_SOURCES,
  type AudioChunk,
  type AudioLevel,
  type AudioSource,
  type AudioSourceStates,
  type SourceState,
  type CaptureStatus,
  type DebugRecordingResult,
  type EchoState,
  type MicState
} from '@shared/audio'
import { IpcChannels } from '@shared/ipc'
import { sendEvent } from '../ipc/events'
import { broadcast } from '../ipc/streams'
import { createLogger, logDirectory } from '../logger'
import { getSettings, onSettingsChanged } from '../settings'
import { sendToOverlay } from '../windows'
import { destroyAudioWorker, ensureAudioWorker, getAudioWorker } from '../windows/audioWorkerWindow'
import { FakeAudioSource } from './fakeSource'
import { AudioCapture, type CaptureEvent } from './capture'
import { EchoGuard } from './echoGuard'
import { PcmRingBuffer } from './ring'
import { VoiceActivityGate, type VadEvent } from './vad'
import { WavWriter } from './wav'

const log = createLogger('audio')

const DEBUG_SECONDS = 30

type ChunkListener = (chunk: AudioChunk) => void
const chunkListeners = new Set<ChunkListener>()
const speechListeners = new Set<ChunkListener>()
const vadListeners = new Set<(source: AudioSource, event: VadEvent) => void>()
const frameVoiceListeners = new Set<(source: AudioSource, voiced: boolean, at: number) => void>()
let eventListener: (source: AudioSource, event: CaptureEvent) => void = () => {}

interface StreamState {
  capture: AudioCapture
  vad: VoiceActivityGate
  ring: PcmRingBuffer | null
  lastSeq: number
  dump: WavWriter | null
}

/** Muted sources capture nothing at all (the device or share is released). */
const muted: Record<AudioSource, boolean> = { system: false, mic: false }
/** Capture state per source (from the capture lifecycle). */
const captureState: Record<AudioSource, CaptureEvent['type'] | 'idle'> = {
  system: 'idle',
  mic: 'idle'
}
/** Speech-to-text is reconnecting for this source (reported by stt/index.ts). */
const sttReconnecting: Record<AudioSource, boolean> = { system: false, mic: false }
let listening = false

// --- worker host -------------------------------------------------------------------

function ensureWorker(): Promise<void> {
  return ensureAudioWorker((reason) => {
    log.warn(`Audio worker process gone (${reason})`)
    for (const source of AUDIO_SOURCES) streams[source].capture.handleWorkerGone()
  }).ready
}

/** Starts the hidden audio worker without capturing (tests: the perf hooks). */
export function prepareAudioWorker(): Promise<void> {
  return ensureWorker()
}

// Dev only: CALLPILOT_FAKE_AUDIO=<file.wav> replaces system audio with that file (silent tests).
let fakeSystem: FakeAudioSource | null | undefined
function fakeSystemAudio(): FakeAudioSource | null {
  if (fakeSystem !== undefined) return fakeSystem
  const path = app.isPackaged ? undefined : process.env['CALLPILOT_FAKE_AUDIO']
  fakeSystem = path
    ? FakeAudioSource.fromFile(
        path,
        handleAudioChunk,
        (state) => handleAudioStatus({ source: 'system', ...state }),
        handleAudioLevel
      )
    : null
  if (fakeSystem) log.warn(`System audio replaced by ${path} (CALLPILOT_FAKE_AUDIO)`)
  return fakeSystem
}

function sendControl(source: AudioSource, command: 'start' | 'stop'): void {
  const fake = source === 'system' ? fakeSystemAudio() : null
  if (fake) {
    if (command === 'start') fake.start()
    else fake.stop()
    return
  }
  const worker = getAudioWorker()
  if (!worker) return
  sendEvent(
    worker.webContents,
    IpcChannels.events.AudioControl,
    command === 'start'
      ? { command, source, deviceId: source === 'mic' ? getSettings().micDeviceId : null }
      : { command, source }
  )
}

// --- per-stream state -------------------------------------------------------------

/** Dev only: CALLPILOT_AUDIO_DUMP=<folder> writes every capture to .wav files there. */
function dumpFolder(): string | null {
  return app.isPackaged ? null : (process.env['CALLPILOT_AUDIO_DUMP'] ?? null)
}

function closeDump(stream: StreamState): void {
  if (!stream.dump) return
  const seconds = stream.dump.close()
  log.info(`Wrote ${seconds.toFixed(1)}s of ${stream.capture.source} audio to ${stream.dump.path}`)
  stream.dump = null
}

function logVadStats(stream: StreamState): void {
  const { totalChunks, speechChunks } = stream.vad.stats
  if (totalChunks === 0) return
  const pct = Math.round((speechChunks / totalChunks) * 100)
  const seconds = (chunks: number) => ((chunks * AUDIO_CHUNK_MS) / 1000).toFixed(1)
  log.info(
    `${stream.capture.source}: sent ${seconds(speechChunks)}s of ${seconds(totalChunks)}s ` +
      `to speech-to-text (${pct}%, silence skipped)`
  )
}

function zeroLevel(source: AudioSource): void {
  broadcast('level', { source, rms: 0, peak: 0 })
}

function makeStream(source: AudioSource): StreamState {
  const stream: StreamState = {
    capture: new AudioCapture(
      source,
      {
        ensure: ensureWorker,
        send: (command) => sendControl(source, command),
        destroy: () => destroyAudioWorker()
      },
      (event) => {
        if (event.type === 'capturing') {
          stream.lastSeq = -1
          const folder = dumpFolder()
          if (folder && !stream.dump) {
            mkdirSync(folder, { recursive: true })
            const stamp = new Date().toISOString().replace(/[:.]/g, '-')
            stream.dump = new WavWriter(join(folder, `${source}-${stamp}.wav`), AUDIO_SAMPLE_RATE)
          }
        } else {
          closeDump(stream)
          stream.vad.reset()
          zeroLevel(source)
          resetEcho()
        }
        captureState[source] = event.type
        eventListener(source, event)
        broadcastSourceStates()
      },
      { info: (m) => log.info(m), warn: (m) => log.warn(m) }
    ),
    vad: new VoiceActivityGate(),
    ring: null,
    lastSeq: -1,
    dump: null
  }
  return stream
}

const streams: Record<AudioSource, StreamState> = {
  system: makeStream('system'),
  mic: makeStream('mic')
}

function applyDebugBuffer(enabled: boolean): void {
  for (const source of AUDIO_SOURCES) {
    streams[source].ring = enabled ? new PcmRingBuffer(DEBUG_SECONDS * AUDIO_SAMPLE_RATE) : null
  }
}
// Applied lazily on first capture: settings must not load at import time.
let debugBufferApplied = false
function ensureDebugBuffer(): void {
  if (debugBufferApplied) return
  debugBufferApplied = true
  applyDebugBuffer(getSettings().audioDebugBuffer)
}

// --- public API -----------------------------------------------------------------------

/** Receives capture lifecycle events per stream (used by appState for the status/tray). */
export function setCaptureEventListener(
  listener: (source: AudioSource, event: CaptureEvent) => void
): void {
  eventListener = listener
}

/** Every chunk, silence included. Returns an unsubscribe function. */
export function onAudioChunk(listener: ChunkListener): () => void {
  chunkListeners.add(listener)
  return () => chunkListeners.delete(listener)
}

/**
 * Only chunks the voice gate passes (speech plus a little pre-roll and hangover): what
 * should go to speech-to-text. `chunk.source` says who is talking: 'system' = Them,
 * 'mic' = Me.
 */
export function onSpeechChunk(listener: ChunkListener): () => void {
  speechListeners.add(listener)
  return () => speechListeners.delete(listener)
}

/** Speech start/end per stream (e.g. to finalise a transcript segment). */
export function onVoiceActivity(
  listener: (source: AudioSource, event: VadEvent) => void
): () => void {
  vadListeners.add(listener)
  return () => vadListeners.delete(listener)
}

// --- echo guard ------------------------------------------------------------------------

/** Keep the hint up this long after the echo stops, so it doesn't flicker between sentences. */
const ECHO_HINT_HOLD_MS = 5000
const echoGuard = new EchoGuard()
let echoReported = false
let echoClearTimer: ReturnType<typeof setTimeout> | undefined

function broadcastEcho(): void {
  const state: EchoState = { detected: echoReported }
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.AudioEchoChanged, state)
  }
}

function updateEcho(echo: boolean): void {
  if (echo) {
    clearTimeout(echoClearTimer)
    echoClearTimer = undefined
    if (echoReported) return
    echoReported = true
    log.warn('Mic is picking up the speakers: dropping those "Me" frames (suggesting headphones)')
    broadcastEcho()
  } else if (echoReported && !echoClearTimer) {
    echoClearTimer = setTimeout(() => {
      echoClearTimer = undefined
      echoReported = false
      log.info('Mic echo cleared')
      broadcastEcho()
    }, ECHO_HINT_HOLD_MS)
  }
}

/** A stream stopped or restarted: the two envelopes no longer line up. */
function resetEcho(): void {
  echoGuard.reset()
  clearTimeout(echoClearTimer)
  echoClearTimer = undefined
  if (echoReported) {
    echoReported = false
    broadcastEcho()
  }
}

export function getEchoState(): EchoState {
  return { detected: echoReported }
}

/** Called by the IPC handler for each 50 ms level reading from the audio worker. */
export function handleAudioLevel(level: AudioLevel): void {
  // A reading that arrives after the stream stopped must not relight the meter.
  if (!streams[level.source].capture.active) return
  broadcast('level', level)
}

/**
 * Every frame of a capturing source: whether it was voiced (above the voice gate's speech
 * threshold, echo excluded) and when it ended. Turn detection times silence with this.
 */
export function onVoiceFrame(
  listener: (source: AudioSource, voiced: boolean, at: number) => void
): () => void {
  frameVoiceListeners.add(listener)
  return () => frameVoiceListeners.delete(listener)
}

/** Called by the IPC handler for each frame from the audio worker. */
export function handleAudioChunk(chunk: AudioChunk): void {
  const stream = streams[chunk.source]
  if (!stream.capture.active) return
  if (stream.lastSeq >= 0 && chunk.seq !== stream.lastSeq + 1 && chunk.seq !== 0) {
    log.debug(`${chunk.source}: dropped ${chunk.seq - stream.lastSeq - 1} chunk(s)`)
  }
  stream.lastSeq = chunk.seq

  stream.dump?.write(chunk.pcm)
  stream.ring?.push(chunk.pcm)
  for (const listener of chunkListeners) listener(chunk)

  let suppress = false
  if (chunk.source === 'system') echoGuard.pushSystem(chunk)
  else {
    suppress = echoGuard.checkMic(chunk)
    updateEcho(echoGuard.echoing)
  }
  const { forward, event } = stream.vad.process(chunk, { suppress })
  if (event) for (const listener of vadListeners) listener(chunk.source, event)
  const voiced = stream.vad.lastVoiced
  for (const listener of frameVoiceListeners) listener(chunk.source, voiced, chunk.timestamp)
  for (const speech of forward) for (const listener of speechListeners) listener(speech)
}

/** Called by the IPC handler when the audio worker reports a stream's state. */
export function handleAudioStatus(status: CaptureStatus): void {
  const { source, ...state } = status
  streams[source].capture.handleStatus(state)
}

function wanted(source: AudioSource): boolean {
  if (muted[source]) return false
  return source === 'mic' ? getSettings().captureMic : true
}
const micWanted = () => wanted('mic')

/** Start listening: system audio, plus the mic if enabled and not muted. */
export function startCapture(): void {
  ensureDebugBuffer()
  listening = true
  log.info(
    `Starting capture (system ${muted.system ? 'muted' : 'on'}, mic ${micWanted() ? 'on' : muted.mic ? 'muted' : 'off'})`
  )
  if (wanted('system')) streams.system.capture.start()
  if (micWanted()) streams.mic.capture.start()
  broadcastSourceStates()
}

function stopStream(source: AudioSource): void {
  const stream = streams[source]
  if (!stream.capture.active) return
  stream.capture.stop()
  logVadStats(stream)
  closeDump(stream)
  stream.vad.reset()
  zeroLevel(source)
  resetEcho()
}

/**
 * Capture one source on its own, outside of listening (Settings > Test transcription).
 * Chunks arrive through onAudioChunk as usual.
 */
export function startTestCapture(source: AudioSource): void {
  ensureDebugBuffer()
  if (listening) throw new Error('Stop listening first.')
  streams[source].capture.start()
}

export function stopTestCapture(source: AudioSource): void {
  if (listening) return
  stopStream(source)
}

/** Stop listening gracefully. */
export function stopCapture(): void {
  listening = false
  log.info('Stopping capture')
  for (const source of AUDIO_SOURCES) stopStream(source)
  broadcastSourceStates()
}

/**
 * Stops every capture immediately (Panic). Destroys the audio worker, so nothing keeps
 * running even if the worker is stuck.
 */
export function pauseAllCapture(): void {
  listening = false
  for (const source of AUDIO_SOURCES) {
    const stream = streams[source]
    if (stream.capture.active) logVadStats(stream)
    stream.capture.hardStop()
    closeDump(stream)
    stream.vad.reset()
    zeroLevel(source)
  }
  resetEcho()
  log.info('All audio capture stopped')
  broadcastSourceStates()
}

// --- mic state ----------------------------------------------------------------------

export function getMicState(): MicState {
  return { enabled: getSettings().captureMic, muted: muted.mic }
}

function broadcastMicState(): void {
  sendToOverlay(IpcChannels.events.AudioMicStateChanged, getMicState())
}

/** Bring a stream in line with listening + setting + mute. */
function syncSource(source: AudioSource): void {
  const capture = streams[source].capture
  if (listening && wanted(source) && !capture.active) capture.start()
  if ((!listening || !wanted(source)) && capture.active) stopStream(source)
  if (!capture.active) captureState[source] = 'idle'
  broadcastSourceStates()
}
const syncMic = () => syncSource('mic')

/** Mute releases the microphone completely (nothing captured); unmute reopens it. */
export function setMicMuted(value: boolean): MicState {
  setSourceMuted('mic', value)
  return getMicState()
}

/** Mutes or unmutes a source: muted, nothing is captured from it (system audio or mic). */
export function setSourceMuted(source: AudioSource, value: boolean): AudioSourceStates {
  if (muted[source] !== value) {
    muted[source] = value
    log.info(`${source === 'mic' ? 'Microphone' : 'System audio'} ${value ? 'muted' : 'unmuted'}`)
    syncSource(source)
    if (source === 'mic') broadcastMicState()
  }
  return getSourceStates()
}

/** Speech-to-text tells us when a source's connection is reconnecting. */
export function reportSttReconnecting(source: AudioSource, reconnecting: boolean): void {
  if (sttReconnecting[source] === reconnecting) return
  sttReconnecting[source] = reconnecting
  broadcastSourceStates()
}

export function getSourceStates(): AudioSourceStates {
  const stateOf = (source: AudioSource): SourceState => {
    if (muted[source]) return 'muted'
    if (!listening || !wanted(source)) return 'off'
    if (captureState[source] === 'capturing' && !sttReconnecting[source]) return 'capturing'
    return 'reconnecting' // starting, retrying after a failure, or speech-to-text reconnecting
  }
  return { system: stateOf('system'), mic: stateOf('mic') }
}

let lastSourceStates = ''
function broadcastSourceStates(): void {
  const states = getSourceStates()
  const key = JSON.stringify(states)
  if (key === lastSourceStates) return
  lastSourceStates = key
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.AudioSourcesChanged, states)
  }
}

onSettingsChanged((next, previous) => {
  if (next.captureMic !== previous.captureMic) {
    syncMic()
    broadcastMicState()
  }
  if (next.micDeviceId !== previous.micDeviceId && streams.mic.capture.active) {
    log.info('Microphone device changed in settings; restarting the mic')
    stopStream('mic')
    syncMic()
  }
  if (next.audioDebugBuffer !== previous.audioDebugBuffer) {
    debugBufferApplied = true
    applyDebugBuffer(next.audioDebugBuffer)
    log.info(`Audio debug buffer ${next.audioDebugBuffer ? 'on' : 'off'}`)
  }
})

// --- debug recorder ---------------------------------------------------------------------

/** Writes the last 30 s of each stream to WAV files in logs/audio/. */
export function saveDebugRecording(): DebugRecordingResult {
  if (!getSettings().audioDebugBuffer) {
    throw new Error('Turn on "Keep the last 30 s of audio" first.')
  }
  const folder = join(logDirectory(), 'audio')
  mkdirSync(folder, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const files: DebugRecordingResult['files'] = []
  for (const source of AUDIO_SOURCES) {
    const samples = streams[source].ring?.snapshot()
    if (!samples || samples.length === 0) continue
    const path = join(folder, `${source}-last${DEBUG_SECONDS}s-${stamp}.wav`)
    const writer = new WavWriter(path, AUDIO_SAMPLE_RATE)
    writer.write(samples)
    files.push({ source, path, seconds: Math.round(writer.close() * 10) / 10 })
  }
  log.info(
    files.length
      ? `Saved debug audio: ${files.map((f) => `${f.source} ${f.seconds}s`).join(', ')}`
      : 'Debug audio: nothing captured yet'
  )
  return { files }
}
