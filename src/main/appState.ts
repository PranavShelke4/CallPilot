/**
 * What CallPilot is doing right now: status (idle / listening / thinking / error),
 * whether it is listening, and the current session. The tray, the overlay's status dot
 * and the shortcuts all go through here, so they always agree.
 */
import { randomUUID } from 'node:crypto'
import { IpcChannels } from '@shared/ipc'
import type { OverlayStatus } from '@shared/types'
import { resetAnswers, setAssistBusyListener } from './assist'
import { pauseAllCapture, setCaptureEventListener, startCapture, stopCapture } from './audio'
import { resetLlmSession } from './llm'
import { createLogger } from './logger'
import {
  resetTranscript,
  setTranscriptionFatalListener,
  startTranscription,
  stopTranscription
} from './stt'
import { hideOverlay, sendToOverlay, setOverlayStatus } from './windows'

const log = createLogger('state')

export interface AppState {
  status: OverlayStatus
  /** Set when status is 'error'. */
  errorMessage: string | null
  listening: boolean
  sessionId: string
}

const state: AppState = {
  status: 'idle',
  errorMessage: null,
  listening: false,
  sessionId: randomUUID()
}

type Listener = (state: Readonly<AppState>) => void
const listeners = new Set<Listener>()

function notify(): void {
  const snapshot = getAppState()
  for (const listener of listeners) listener(snapshot)
}

/** Failures in a row before the tray and overlay turn red (capture keeps retrying). */
const FAILURES_BEFORE_ERROR = 3

/** Streams currently failing repeatedly; the status stays red until all recover. */
const failingStreams = new Set<string>()

setCaptureEventListener((source, event) => {
  if (!state.listening) {
    failingStreams.clear()
    return
  }
  if (event.type === 'capturing' || event.type === 'stopped') {
    failingStreams.delete(source)
    if (failingStreams.size === 0 && state.status === 'error') setAppStatus('listening')
  }
  if (event.type === 'failed' && event.failures >= FAILURES_BEFORE_ERROR) {
    failingStreams.add(source)
    setAppStatus('error', `${event.message} Retrying…`)
  }
})

setTranscriptionFatalListener((message) => {
  if (state.listening) setAppStatus('error', message)
})

// "Thinking" while an answer is being written; an error status is left alone.
setAssistBusyListener((busy) => {
  if (busy && state.status !== 'error') setAppStatus('thinking')
  else if (!busy && state.status === 'thinking')
    setAppStatus(state.listening ? 'listening' : 'idle')
})

export function getAppState(): Readonly<AppState> {
  return { ...state }
}

/** Runs `listener` after every state change. Returns an unsubscribe function. */
export function onAppStateChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setAppStatus(status: OverlayStatus, errorMessage?: string): void {
  state.status = status
  state.errorMessage = status === 'error' ? (errorMessage ?? null) : null
  setOverlayStatus(status)
  if (status === 'error') log.warn(`Status: error${errorMessage ? ` (${errorMessage})` : ''}`)
  notify()
}

export function setListening(listening: boolean): void {
  if (state.listening === listening) return
  state.listening = listening
  if (listening) {
    startCapture()
    startTranscription()
  } else {
    stopCapture()
    void stopTranscription()
  }
  log.info(listening ? 'Listening started' : 'Listening stopped')
  setAppStatus(listening ? 'listening' : 'idle')
}

/** Returns true if CallPilot is now listening. */
export function toggleListening(): boolean {
  setListening(!state.listening)
  return state.listening
}

/** Ends the current session (stops listening) and starts an empty one. */
export function startNewSession(): void {
  setListening(false)
  state.sessionId = randomUUID()
  resetTranscript(state.sessionId)
  resetAnswers()
  resetLlmSession()
  setAppStatus('idle')
  sendToOverlay(IpcChannels.events.SessionStarted, {
    id: state.sessionId,
    startedAt: new Date().toISOString()
  })
  sendToOverlay(IpcChannels.events.OverlayToast, { text: 'New session' })
  log.info('New session started')
}

/** Panic: hide the overlay and stop all audio capture immediately. */
export function panic(): void {
  hideOverlay()
  pauseAllCapture()
  void stopTranscription()
  if (state.listening) {
    state.listening = false
    log.info('Listening stopped (panic)')
  }
  setAppStatus('idle')
}
