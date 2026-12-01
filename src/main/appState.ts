/**
 * What CallPilot is doing right now: status (idle / listening / thinking / error),
 * whether it is listening, and the current session. The tray, the overlay's status dot
 * and the shortcuts all go through here, so they always agree.
 */
import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import { sendEvent } from './ipc/events'
import { IpcChannels } from '@shared/ipc'
import type { SessionMode } from '@shared/answers'
import { effectiveModel } from '@shared/llmModels'
import type { SessionEndResult, SessionInfo, SessionSetup } from '@shared/sessions'
import type { OverlayStatus } from '@shared/types'
import { getAnswerHistory, resetAnswers, setAssistBusyListener } from './assist'
import { sessionTranscript } from './assist/context'
import { cloud } from './cloud'
import { completeLlm, warmUpLlm } from './llm'
import { startHealthMonitor, stopHealthMonitor } from './providers'
import { buildNotesPrompt } from './sessions/notes'
import { saveNotes } from './sessions/history'
import { pauseAllCapture, setCaptureEventListener, startCapture, stopCapture } from './audio'
import { resetLlmSession } from './llm'
import type { ParsedDocument } from './documents/parse'
import { createLogger } from './logger'
import {
  adoptSavedSession,
  beginSession,
  setSessionContext,
  currentSession,
  endCurrentSession,
  sessionInfo
} from './sessions'
import { getPlannedInput, getPlannedSession, markSessionLive } from './sessions/home'
import type { Document } from 'mongodb'
import { SESSION_TYPES, type SessionType } from '@shared/home'
import { TRANSCRIPTION_LANGUAGES } from '@shared/transcript'
import {
  DEPTH_LENGTH,
  LANE_MODELS,
  modeForType,
  prepVocabulary,
  sessionContextText,
  sttLanguage
} from '@shared/wizard'
import { getResume, markResumeUsed, resumeProfileText } from './resumes'
import { getSettings, updateSettings } from './settings'
import {
  getSessionTranscript,
  resetTranscript,
  setPrepVocabulary,
  setTranscriptionFatalListener,
  startTranscription,
  stopTranscription
} from './stt'
import {
  hideOverlay,
  sendToOverlay,
  setOverlayStatus,
  openHomeWindow,
  setSessionLive,
  showOverlay
} from './windows'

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
  // The last session was ended (End): starting to listen opens a new one. Pausing and
  // resuming (Pause / Resume, or the shortcut) keep the same session.
  if (listening && currentSession().endedAt !== null) startNewSession()
  // Listening needs the overlay: show it (it starts hidden behind the Home dashboard).
  if (listening) {
    showOverlay()
    warmUpLlm(currentSession().id)
  }
  state.listening = listening
  broadcastListening()
  setSessionLive(listening) // stealth is locked on while listening
  if (listening) {
    if (getSettings().cloudMode === 'cloud') {
      // Metered listening: stops when the time is used up (unless Auto-extend adds more).
      void cloud.startListening((message) => {
        sendToOverlay(IpcChannels.events.OverlayToast, { text: 'Session time used up' })
        setAppStatus('error', message)
        setListening(false)
      })
    }
    startCapture()
    startTranscription()
    startHealthMonitor()
  } else {
    stopHealthMonitor()
    stopCapture()
    void stopTranscription()
    void cloud.stopListening()
  }
  log.info(listening ? 'Listening started' : 'Listening stopped')
  setAppStatus(listening ? 'listening' : 'idle')
}

/** Tells every window whether CallPilot is listening (the Pause / Resume button). */
function broadcastListening(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.ListeningChanged, { listening: state.listening })
  }
}

/** Returns true if CallPilot is now listening. */
export function toggleListening(): boolean {
  setListening(!state.listening)
  return state.listening
}

function sessionDefaults(): { mode: SessionMode; language: string; model: string } {
  const s = getSettings()
  return { mode: s.sessionMode, language: s.transcriptionLanguage, model: s.llmModel }
}

/** The session the app starts with (untitled; saved only once something happens in it). */
export function initSession(): void {
  beginSession(state.sessionId, sessionDefaults())
}

/**
 * Ends the current session (stops listening) and starts a new one: from the New session
 * form (`setup`: its mode, language and model become the current settings) or empty.
 */
export function startNewSession(
  setup?: SessionSetup,
  documents: ParsedDocument[] = []
): SessionInfo {
  setListening(false)
  void endCurrentSession()
  if (setup) {
    updateSettings({
      sessionMode: setup.mode,
      transcriptionLanguage: setup.language,
      llmModel: setup.model
    })
  }
  state.sessionId = randomUUID()
  beginSession(state.sessionId, sessionDefaults(), setup, documents)
  setPrepVocabulary([]) // no prep pack for an unplanned session
  resetTranscript(state.sessionId)
  resetAnswers()
  resetLlmSession()
  setAppStatus('idle')
  const info = sessionInfo()
  sendToOverlay(IpcChannels.events.SessionStarted, info)
  sendToOverlay(IpcChannels.events.OverlayToast, {
    text: setup ? 'Session started' : 'New session'
  })
  log.info('New session started')
  return info
}

/** Tells every window the session list changed (Home refreshes). */
export function notifyHomeChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.HomeChanged, {})
  }
}

/**
 * The wizard's choices take effect for the session: answer style, model lane, Auto Answer,
 * language, and the resume / instructions / context the answers use.
 */
const oneOfType = (v: unknown): SessionType =>
  SESSION_TYPES.includes(v as SessionType) ? (v as SessionType) : 'regular'

async function applySessionPlan(id: string, row: Document): Promise<void> {
  const input = await getPlannedInput(id)
  // The prep pack's names and terms boost recognition (Flux takes them live).
  setPrepVocabulary(input ? prepVocabulary(input) : [])
  if (!input) return
  const settings = getSettings()
  const style = input.style
  updateSettings({
    sessionMode: modeForType(input.type),
    transcriptionLanguage: sttLanguage(
      input.language ?? settings.transcriptionLanguage,
      TRANSCRIPTION_LANGUAGES.map((l) => l.code)
    ),
    ...(style
      ? {
          answerFormat: style.format,
          answerLength: DEPTH_LENGTH[style.depth],
          answerTone: style.tone,
          codingLanguage: style.codingLanguage,
          autoAnswer: style.autoAnswer,
          llmModel: LANE_MODELS[settings.llmProvider][style.lane]
        }
      : {})
  })
  let resumeText = ''
  if (input.resumeId) {
    const resume = await getResume(input.resumeId).catch(() => null)
    if (resume) resumeText = resumeProfileText(resume)
  }
  setSessionContext({
    instructions: style?.instructions ?? String(row['instructions'] ?? ''),
    context: sessionContextText(input),
    resumeText,
    plan: {
      round: input.round ?? '',
      interviewers: (input.interviewers ?? []).map((i) => i.name.trim()).filter(Boolean),
      jd: input.jd ?? null,
      deal: input.deal ?? null
    }
  })
}

/**
 * Starts a planned session from Home: it becomes the current session (its record already
 * exists, so it is updated rather than re-created), the overlay shows and listening starts.
 */
export async function startPlannedSession(id: string): Promise<SessionInfo> {
  const row = await getPlannedSession(id)
  if (!row) throw new Error('That session no longer exists.')
  if (row['status'] === 'ended') throw new Error('That session has already ended.')
  setListening(false)
  await endCurrentSession().catch(() => {})
  const str = (k: string) => String(row[k] ?? '')
  state.sessionId = id
  adoptSavedSession(id)
  beginSession(id, sessionDefaults(), {
    title: str('title'),
    mode: modeForType(oneOfType(row['type'])),
    company: str('company'),
    role: str('role'),
    language: str('language') || getSettings().transcriptionLanguage,
    model: str('model')
  })
  await applySessionPlan(id, row)
  resetTranscript(id)
  resetAnswers()
  resetLlmSession()
  await markSessionLive(id, new Date())
  if (typeof row['resume_id'] === 'string') void markResumeUsed(row['resume_id']).catch(() => {})
  const info = sessionInfo()
  sendToOverlay(IpcChannels.events.SessionStarted, info)
  showOverlay()
  setListening(true)
  notifyHomeChanged()
  log.info('Planned session started')
  return info
}

/**
 * Ends the session: a fresh session starts right away, and AI notes for the ended one are
 * written (summary, questions, answers, action items, follow-up email) and saved.
 */
export async function endSessionWithNotes(): Promise<SessionEndResult> {
  const ended = currentSession()
  const transcript = sessionTranscript(getSessionTranscript().segments, 15_000)
  const answers = getAnswerHistory()
    .filter((e) => e.state === 'done' && e.text.trim())
    .map((e) => ({ question: e.question ?? e.action ?? '', answer: e.text }))
  // Stop and close the session, but don't start a new one: its transcript and answers stay
  // on screen until the user starts listening (or a new session) again.
  setListening(false)
  await endCurrentSession().catch(() => {})
  setAppStatus('idle')
  sendToOverlay(IpcChannels.events.SessionStarted, sessionInfo())
  sendToOverlay(IpcChannels.events.OverlayToast, { text: 'Session ended' })
  notifyHomeChanged()
  // Session over: the overlay closes and the dashboard comes forward (notes keep writing).
  hideOverlay()
  openHomeWindow()
  log.info('Session ended')
  if (!transcript && answers.length === 0) {
    return { id: ended.id, notes: null, saved: false, problem: 'Nothing was said in that session.' }
  }
  sendToOverlay(IpcChannels.events.OverlayToast, { text: 'Writing session notes…' })
  try {
    const s = getSettings()
    const model = effectiveModel(s.llmProvider, s.llmModel)
    const { system, messages } = buildNotesPrompt({
      title: ended.title,
      mode: ended.mode,
      company: ended.company,
      role: ended.role,
      transcript,
      answers
    })
    const notes = (
      await completeLlm({ system, messages, model, maxTokens: 2500, timeoutMs: 120_000 })
    ).trim()
    const saved = await saveNotes(ended.id, notes, model).catch(() => false)
    sendToOverlay(IpcChannels.events.OverlayToast, {
      text: saved ? 'Session notes saved' : 'Notes written (not saved: no database)'
    })
    log.info(`Session notes written${saved ? ' and saved' : ''}`)
    return { id: ended.id, notes, saved }
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error)
    log.warn(`Session notes failed: ${problem}`)
    sendToOverlay(IpcChannels.events.OverlayToast, { text: 'Session notes failed' })
    return { id: ended.id, notes: null, saved: false, problem }
  }
}

/** Panic: hide the overlay and stop all audio capture immediately. */
export function panic(): void {
  hideOverlay()
  pauseAllCapture()
  void stopTranscription()
  // Stop metering too (CallPilot cloud): heartbeats and the server session.
  void cloud.stopListening()
  if (state.listening) {
    state.listening = false
    broadcastListening()
    setSessionLive(false)
    log.info('Listening stopped (panic)')
  }
  setAppStatus('idle')
}
