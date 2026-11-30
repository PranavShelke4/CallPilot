/**
 * Audio capture in the main process.
 *
 * The hidden audio worker captures two separate streams, 'system' (the other people,
 * "Them") and 'mic' (you, "Me"), and sends 100 ms PCM16 chunks (`audio:chunk`). Per
 * stream, this module:
 *   - starts/stops it and restarts it on failure (capture.ts)
 *   - forwards levels to the overlay meters
 *   - runs voice activity detection, so only speech reaches speech-to-text (vad.ts)
 *   - optionally keeps the last 30 s for the debug recorder (ring.ts)
 *
 * Subscribe with onSpeechChunk() for speech-to-text (silence removed) or onAudioChunk()
 * for everything.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import {
  AUDIO_SAMPLE_RATE,
  AUDIO_SOURCES,
  type AudioChunk,
  type AudioSource,
  type CaptureStatus,
  type DebugRecordingResult,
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
import { PcmRingBuffer } from './ring'
import { VoiceActivityGate, type VadEvent } from './vad'
import { WavWriter } from './wav'

const log = createLogger('audio')

const DEBUG_SECONDS = 30

type ChunkListener = (chunk: AudioChunk) => void
const chunkListeners = new Set<ChunkListener>()
const speechListeners = new Set<ChunkListener>()
const vadListeners = new Set<(source: AudioSource, event: VadEvent) => void>()
let eventListener: (source: AudioSource, event: CaptureEvent) => void = () => {}

interface StreamState {
  capture: AudioCapture
  vad: VoiceActivityGate
  ring: PcmRingBuffer | null
  lastSeq: number
  dump: WavWriter | null
}

let micMuted = false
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
    ? FakeAudioSource.fromFile(path, handleAudioChunk, (state) =>
        handleAudioStatus({ source: 'system', ...state })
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
  log.info(
    `${stream.capture.source}: sent ${(speechChunks / 10).toFixed(1)}s of ${(totalChunks / 10).toFixed(1)}s ` +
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
        }
        eventListener(source, event)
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

/** Called by the IPC handler for each chunk from the audio worker. */
export function handleAudioChunk(chunk: AudioChunk): void {
  const stream = streams[chunk.source]
  if (!stream.capture.active) return
  if (stream.lastSeq >= 0 && chunk.seq !== stream.lastSeq + 1 && chunk.seq !== 0) {
    log.debug(`${chunk.source}: dropped ${chunk.seq - stream.lastSeq - 1} chunk(s)`)
  }
  stream.lastSeq = chunk.seq

  stream.dump?.write(chunk.pcm)
  stream.ring?.push(chunk.pcm)
  broadcast('level', { source: chunk.source, rms: chunk.rms, peak: chunk.peak })
  for (const listener of chunkListeners) listener(chunk)

  const { forward, event } = stream.vad.process(chunk)
  if (event) for (const listener of vadListeners) listener(chunk.source, event)
  for (const speech of forward) for (const listener of speechListeners) listener(speech)
}

/** Called by the IPC handler when the audio worker reports a stream's state. */
export function handleAudioStatus(status: CaptureStatus): void {
  const { source, ...state } = status
  streams[source].capture.handleStatus(state)
}

function micWanted(): boolean {
  return getSettings().captureMic && !micMuted
}

/** Start listening: system audio, plus the mic if enabled and not muted. */
export function startCapture(): void {
  ensureDebugBuffer()
  listening = true
  log.info(`Starting capture (mic ${micWanted() ? 'on' : micMuted ? 'muted' : 'off'})`)
  streams.system.capture.start()
  if (micWanted()) streams.mic.capture.start()
}

function stopStream(source: AudioSource): void {
  const stream = streams[source]
  if (!stream.capture.active) return
  stream.capture.stop()
  logVadStats(stream)
  closeDump(stream)
  stream.vad.reset()
  zeroLevel(source)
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
  log.info('All audio capture stopped')
}

// --- mic state ----------------------------------------------------------------------

export function getMicState(): MicState {
  return { enabled: getSettings().captureMic, muted: micMuted }
}

function broadcastMicState(): void {
  sendToOverlay(IpcChannels.events.AudioMicStateChanged, getMicState())
}

/** Bring the mic stream in line with listening + setting + mute. */
function syncMic(): void {
  const mic = streams.mic.capture
  if (listening && micWanted() && !mic.active) mic.start()
  if ((!listening || !micWanted()) && mic.active) stopStream('mic')
}

/** Mute releases the microphone completely (nothing captured); unmute reopens it. */
export function setMicMuted(muted: boolean): MicState {
  if (micMuted !== muted) {
    micMuted = muted
    log.info(`Microphone ${muted ? 'muted' : 'unmuted'}`)
    syncMic()
    broadcastMicState()
  }
  return getMicState()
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
