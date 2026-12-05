/**
 * Practice (Home): runs a mock interview as a real session (type "mock", copied from the picked
 * session's company, role, job description and resume). The microphone goes through the normal
 * speech-to-text path; system audio is muted meanwhile (the interviewer's voice comes from
 * CallPilot itself and is added to the transcript as "Them"). Live suggestions: the overlay stays
 * on with Auto Answer. When the interview ends, the session ends and its report (with the
 * debrief) opens. Settings changed for the practice are put back afterwards.
 */
import { BrowserWindow, net } from 'electron'
import { IpcChannels } from '@shared/ipc'
import {
  IDLE_PRACTICE,
  type OpenAiVoice,
  type PracticeStartInput,
  type PracticeState
} from '@shared/practice'
import { endSessionWithNotes, startPlannedSession } from '../appState'
import { getSourceStates, setSourceMuted } from '../audio'
import { sendEvent } from '../ipc/events'
import { getApiKey } from '../keys'
import { completeLlm } from '../llm'
import { createLogger } from '../logger'
import { createPlannedSession, getPlannedInput } from '../sessions/home'
import { currentSession, onSessionEnded } from '../sessions'
import { getSettings, updateSettings } from '../settings'
import { addSpokenLine, onTranscriptUpdate, onTurn } from '../stt'
import { hideOverlay } from '../windows'
import { PracticeEngine } from './engine'

const log = createLogger('practice')

let engine: PracticeEngine | null = null
let idle: PracticeState = IDLE_PRACTICE
/** What the practice changed, to put back. */
let restore: { autoAnswer: boolean; captureMic: boolean; systemMuted: boolean } | null = null
let ending = false

function publish(state: PracticeState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.PracticeChanged, state)
  }
}

export function getPracticeState(): PracticeState {
  return engine?.snapshot ?? idle
}

function putBack(): void {
  if (!restore) return
  setSourceMuted('system', restore.systemMuted)
  updateSettings({ autoAnswer: restore.autoAnswer, captureMic: restore.captureMic })
  restore = null
}

let wired = false
function wire(): void {
  if (wired) return
  wired = true
  onTurn((event) => {
    if (event.type === 'end' && event.speaker === 'me')
      engine?.turnEnded(event.text, event.start, event.end)
  })
  onTranscriptUpdate((update) => {
    if (update.type === 'upsert' && update.segment.speaker === 'me' && !update.segment.isFinal) {
      engine?.partialSpeech(update.segment.text, update.segment.start, update.segment.end)
    }
  })
  // The session ended some other way (overlay End, tray): the practice stops with it.
  onSessionEnded(() => {
    if (!engine || ending) return
    const sessionId = engine.snapshot.sessionId
    engine.stop()
    engine = null
    putBack()
    idle = { ...IDLE_PRACTICE, lastSessionId: sessionId }
    publish(idle)
    log.info('Practice stopped: the session ended')
  })
}

export async function startPractice(input: PracticeStartInput): Promise<PracticeState> {
  if (engine) throw new Error('A practice interview is already running.')
  const plan = await getPlannedInput(input.sessionId)
  if (!plan) throw new Error('That session no longer exists.')
  if (!plan.company.trim() && !plan.role.trim()) {
    throw new Error('Pick a session with a company or role (edit it in the wizard).')
  }
  wire()
  const id = await createPlannedSession({ ...plan, type: 'mock', scheduledAt: null })
  const s = getSettings()
  restore = {
    autoAnswer: s.autoAnswer,
    captureMic: s.captureMic,
    systemMuted: getSourceStates().system === 'muted'
  }
  // Only the microphone: the interviewer's voice must not come back in as "Them".
  setSourceMuted('system', true)
  updateSettings({ captureMic: true })
  try {
    await startPlannedSession(id)
  } catch (error) {
    putBack()
    throw error
  }
  // After the session plan (its style may set Auto Answer): suggestions on or off.
  updateSettings({ autoAnswer: input.liveSuggestions })
  if (!input.liveSuggestions) hideOverlay()

  const session = currentSession()
  const title = [plan.company, plan.role].filter(Boolean).join(' · ')
  engine = new PracticeEngine(
    {
      complete: (req) => completeLlm({ ...req, timeoutMs: 30_000 }),
      addInterviewerLine: (text, start, end) => addSpokenLine('them', text, start, end),
      publish,
      finished: () => void endPractice()
    },
    {
      mode: input.mode,
      company: plan.company,
      role: plan.role,
      round: plan.round ?? '',
      interviewers: (plan.interviewers ?? []).map((i) => i.name.trim()).filter(Boolean),
      jd: plan.jd ?? null,
      jdText: plan.jdText ?? '',
      resume: session.resumeText
    },
    {
      sessionId: id,
      title,
      questions: input.questions,
      liveSuggestions: input.liveSuggestions
    }
  )
  engine.begin()
  log.info(`Practice started (${input.mode}, ${input.questions} questions)`)
  return engine.snapshot
}

/** Ends the practice: the session ends and its report (with the debrief) opens. */
export async function endPractice(): Promise<void> {
  if (!engine || ending) return
  ending = true
  const current = engine
  current.stop()
  const sessionId = current.snapshot.sessionId
  publish({ ...current.snapshot, status: 'ending' })
  try {
    const session = currentSession()
    // Stops listening right away; the report keeps writing in its window.
    const ended =
      session.id === sessionId && session.endedAt === null ? endSessionWithNotes() : null
    putBack()
    void ended?.catch((error: unknown) => log.warn(`Ending the practice session failed: ${error}`))
  } finally {
    engine = null
    ending = false
    idle = { ...IDLE_PRACTICE, lastSessionId: sessionId }
    publish(idle)
    log.info('Practice ended')
  }
}

type Step = 'spoken' | 'done' | 'repeat' | 'skip' | 'retry'

export function practiceStep(step: Step, spoken?: { id: string; startedAt: number }): void {
  if (!engine) return
  if (step === 'spoken' && spoken) engine.spoken(spoken.id, spoken.startedAt)
  else if (step === 'done') engine.finishAnswer()
  else if (step === 'repeat') engine.repeat()
  else if (step === 'skip') engine.skip()
  else if (step === 'retry') engine.retry()
}

/** OpenAI text-to-speech: MP3 bytes for the Practice page to play. */
export async function synthesizeSpeech(text: string, voice: OpenAiVoice): Promise<Uint8Array> {
  const key = getApiKey('openai')
  if (!key) throw new Error('OpenAI voices need an OpenAI key (Settings › API keys).')
  const res = await net.fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4o-mini-tts',
      voice,
      input: text,
      response_format: 'mp3',
      instructions: 'Speak as a friendly, professional job interviewer, at a natural pace.'
    }),
    signal: AbortSignal.timeout(30_000)
  })
  if (!res.ok) {
    throw new Error(
      res.status === 401
        ? 'OpenAI rejected the key for text-to-speech.'
        : `OpenAI text-to-speech failed (HTTP ${res.status}).`
    )
  }
  return new Uint8Array(await res.arrayBuffer())
}
