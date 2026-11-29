/**
 * Audio capture in the main process.
 *
 * The hidden audio worker window captures system audio and sends 100 ms PCM16 chunks
 * (`audio:chunk`). This module starts/stops it, restarts it on failure (capture.ts),
 * hands chunks to subscribers (speech-to-text, later), forwards levels to the overlay
 * meter, and in development can dump the audio to a .wav file.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { AudioChunk, CaptureStatus } from '@shared/audio'
import { IpcChannels } from '@shared/ipc'
import { sendEvent } from '../ipc/events'
import { createLogger } from '../logger'
import { sendToOverlay } from '../windows'
import { destroyAudioWorker, ensureAudioWorker, getAudioWorker } from '../windows/audioWorkerWindow'
import { SystemAudioCapture, type CaptureEvent } from './capture'
import { WavWriter } from './wav'

const log = createLogger('audio')

type ChunkListener = (chunk: AudioChunk) => void
const chunkListeners = new Set<ChunkListener>()
let eventListener: (event: CaptureEvent) => void = () => {}

let lastSeq = -1
let dump: WavWriter | null = null

/** Dev only: CALLPILOT_AUDIO_DUMP=<folder> writes each capture to a .wav file there. */
function dumpFolder(): string | null {
  return app.isPackaged ? null : (process.env['CALLPILOT_AUDIO_DUMP'] ?? null)
}

function closeDump(): void {
  if (!dump) return
  const seconds = dump.close()
  log.info(`Wrote ${seconds.toFixed(1)}s of system audio to ${dump.path}`)
  dump = null
}

const capture = new SystemAudioCapture(
  {
    ensure: () =>
      ensureAudioWorker((reason) => {
        log.warn(`Audio worker process gone (${reason})`)
        capture.handleWorkerGone()
      }).ready,
    send: (command) => {
      const worker = getAudioWorker()
      if (worker) sendEvent(worker.webContents, IpcChannels.events.AudioControl, { command })
    },
    destroy: () => destroyAudioWorker()
  },
  (event) => {
    if (event.type === 'capturing') {
      lastSeq = -1
      const folder = dumpFolder()
      if (folder && !dump) {
        mkdirSync(folder, { recursive: true })
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        dump = new WavWriter(join(folder, `system-${stamp}.wav`), 16_000)
      }
    }
    if (event.type !== 'capturing') {
      closeDump()
      sendToOverlay(IpcChannels.events.AudioLevel, { source: 'system', rms: 0, peak: 0 })
    }
    eventListener(event)
  },
  log
)

/** Receives capture lifecycle events (used by appState for the status/tray). */
export function setCaptureEventListener(listener: (event: CaptureEvent) => void): void {
  eventListener = listener
}

/** Subscribe to 100 ms chunks of mono 16 kHz PCM16 audio. Returns an unsubscribe function. */
export function onAudioChunk(listener: ChunkListener): () => void {
  chunkListeners.add(listener)
  return () => chunkListeners.delete(listener)
}

/** Called by the IPC handler for each chunk from the audio worker. */
export function handleAudioChunk(chunk: AudioChunk): void {
  if (!capture.active) return
  if (lastSeq >= 0 && chunk.seq !== lastSeq + 1 && chunk.seq !== 0) {
    log.debug(`Dropped ${chunk.seq - lastSeq - 1} audio chunk(s)`)
  }
  lastSeq = chunk.seq
  dump?.write(chunk.pcm)
  sendToOverlay(IpcChannels.events.AudioLevel, {
    source: chunk.source,
    rms: chunk.rms,
    peak: chunk.peak
  })
  for (const listener of chunkListeners) listener(chunk)
}

/** Called by the IPC handler when the audio worker reports its state. */
export function handleAudioStatus(status: CaptureStatus): void {
  capture.handleStatus(status)
}

/** Start capturing system audio (Start listening). */
export function startCapture(): void {
  log.info('Starting system audio capture')
  capture.start()
}

/** Stop capturing gracefully (Stop listening). */
export function stopCapture(): void {
  log.info('Stopping system audio capture')
  capture.stop()
  closeDump()
}

/**
 * Stops every capture immediately (Panic). Destroys the audio worker, so nothing keeps
 * running even if the worker is stuck.
 */
export function pauseAllCapture(): void {
  capture.hardStop()
  closeDump()
  sendToOverlay(IpcChannels.events.AudioLevel, { source: 'system', rms: 0, peak: 0 })
  log.info('All audio capture stopped')
}
