/**
 * Home › Practice: pick a session, a mode and a voice, then an AI interviewer asks questions
 * out loud and listens to the spoken answers. Ends with the Session Report's debrief.
 */
import { useEffect, useMemo, useState } from 'react'
import type { HomeSession } from '@shared/home'
import {
  DEFAULT_QUESTIONS,
  OPENAI_VOICES,
  PRACTICE_MODE_INFO,
  PRACTICE_MODES,
  QUESTION_COUNTS,
  type PracticeMode,
  type PracticeState
} from '@shared/practice'
import { Card, DangerButton, PillButton, Segmented, Select, Spinner, Toggle } from '@ui'
import { bridge } from '../lib/bridge'
import { speak, systemVoices } from './speech'
import { errorText, useInterviewerVoice, usePracticeState } from './usePractice'

const sessionLabel = (s: HomeSession) =>
  [s.company, s.role, s.round].filter(Boolean).join(' · ') || s.title

/** Sessions with something to interview about (interview or mock, a company or role). */
function usePracticeSessions(): HomeSession[] | null | undefined {
  const [sessions, setSessions] = useState<HomeSession[] | null | undefined>(undefined)
  useEffect(() => {
    void bridge()
      .invoke('home:sessions')
      .then((list) => {
        if (!list) return setSessions(null)
        // One entry per company + role + round (practices make more sessions of the same).
        const seen = new Set<string>()
        setSessions(
          list
            .filter((s) => (s.type === 'interview' || s.type === 'mock') && (s.company || s.role))
            .filter((s) => {
              const key = sessionLabel(s).toLowerCase()
              if (seen.has(key)) return false
              seen.add(key)
              return true
            })
        )
      })
      .catch(() => setSessions(null))
  }, [])
  return sessions
}

function useVoiceSettings() {
  const [voice, setVoice] = useState<string | null>(null)
  const [hasOpenAi, setHasOpenAi] = useState(false)
  const [system, setSystem] = useState<string[]>([])
  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then((s) => setVoice(s.practiceVoice))
      .catch(() => setVoice(''))
    void bridge()
      .invoke('keys:has', { provider: 'openai' })
      .then((k) => setHasOpenAi(k.hasKey))
      .catch(() => {})
    void systemVoices().then((v) => setSystem(v.map((x) => x.name)))
  }, [])
  const choose = (value: string) => {
    setVoice(value)
    void bridge().invoke('settings:update', { practiceVoice: value })
  }
  return { voice: voice ?? '', loaded: voice !== null, hasOpenAi, system, choose }
}

function Setup({ voices }: { voices: ReturnType<typeof useVoiceSettings> }) {
  const sessions = usePracticeSessions()
  const [sessionId, setSessionId] = useState('')
  const [mode, setMode] = useState<PracticeMode>('behavioral')
  const [questions, setQuestions] = useState<number>(DEFAULT_QUESTIONS.behavioral)
  const [live, setLive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const chosen = sessionId || sessions?.[0]?.id || ''

  const voiceOptions = useMemo(
    () => [
      {
        value: '',
        label: voices.hasOpenAi ? 'Automatic (OpenAI · alloy)' : 'Automatic (system voice)'
      },
      ...OPENAI_VOICES.map((v) => ({
        value: `openai:${v}`,
        label: `OpenAI · ${v}${voices.hasOpenAi ? '' : ' (needs an OpenAI key)'}`,
        disabled: !voices.hasOpenAi
      })),
      ...voices.system.map((name) => ({ value: `system:${name}`, label: `System · ${name}` }))
    ],
    [voices.hasOpenAi, voices.system]
  )

  const testVoice = () => {
    setTesting(true)
    setError(null)
    speak(
      'Hi, thanks for joining. Tell me about a project you’re proud of.',
      voices.voice,
      voices.hasOpenAi,
      new AbortController().signal,
      (reason) => setError(`Used the system voice: ${reason}`)
    )
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setTesting(false))
  }

  const start = () => {
    if (!chosen) return
    setBusy(true)
    setError(null)
    bridge()
      .invoke('practice:start', { sessionId: chosen, mode, questions, liveSuggestions: live })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false))
  }

  if (sessions === undefined) {
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner size={24} />
      </div>
    )
  }
  if (!sessions?.length) {
    return (
      <Card title="Plan an interview first">
        <p className="text-body text-muted">
          {sessions === null
            ? 'Practice needs the session database (Settings › API keys › MongoDB).'
            : 'Practice uses an interview session’s company, role and job description. Create one, then come back.'}
        </p>
        {sessions !== null && (
          <div className="mt-3">
            <PillButton
              variant="accent"
              label="New session"
              onClick={() => void bridge().invoke('window:openWizard', {})}
            />
          </div>
        )}
      </Card>
    )
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Card
        title="Interview"
        description="Company, role, job description and resume come from this session."
      >
        <Select
          label="Session"
          value={chosen}
          onChange={setSessionId}
          options={sessions.map((s) => ({ value: s.id, label: sessionLabel(s) }))}
        />
      </Card>
      <Card title="Mode">
        <Segmented
          label="Practice mode"
          value={mode}
          onChange={(m) => {
            setMode(m)
            setQuestions(DEFAULT_QUESTIONS[m])
          }}
          options={PRACTICE_MODES.map((m) => ({ value: m, label: PRACTICE_MODE_INFO[m].label }))}
        />
        <p className="mt-2 text-label text-muted">{PRACTICE_MODE_INFO[mode].description}</p>
        <div className="mt-3 w-48">
          <Select
            label="Questions"
            value={String(questions)}
            onChange={(v) => setQuestions(Number(v))}
            options={QUESTION_COUNTS.map((n) => ({ value: String(n), label: `${n} questions` }))}
          />
        </div>
      </Card>
      <Card title="Voice and overlay">
        <div className="flex items-end gap-3">
          <Select
            className="flex-1"
            label="Interviewer voice"
            value={voices.voice}
            disabled={!voices.loaded}
            onChange={voices.choose}
            options={voiceOptions}
          />
          <PillButton
            label={testing ? 'Playing…' : 'Test voice'}
            disabled={testing}
            onClick={testVoice}
          />
        </div>
        <Toggle
          className="mt-4"
          checked={live}
          onChange={setLive}
          label="Live suggestions"
          description="Keep the overlay on and let it suggest answers while you practise."
        />
        <p className="mt-3 text-label text-muted">
          Use headphones if you can, so the interviewer’s voice doesn’t reach your microphone.
        </p>
      </Card>
      {error && <p className="text-label text-danger">{error}</p>}
      <div>
        <PillButton
          variant="accent"
          size="lg"
          label="Start practice"
          loading={busy}
          onClick={start}
        />
      </div>
    </div>
  )
}

const STATUS_TEXT: Record<PracticeState['status'], string> = {
  idle: '',
  thinking: 'The interviewer is thinking…',
  speaking: 'The interviewer is speaking…',
  listening: 'Your turn: answer out loud. Pause when you’re done.',
  ending: 'Finishing. Your report is opening…',
  error: ''
}

function Running({ state, note }: { state: PracticeState; note: string | null }) {
  const step = (s: 'done' | 'repeat' | 'skip' | 'retry') =>
    void bridge()
      .invoke('practice:step', { step: s })
      .catch(() => {})
  const kind = state.current?.kind
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div className="flex items-center gap-3 text-label text-muted">
        <span className="font-medium text-fg">{state.title}</span>
        <span>· {PRACTICE_MODE_INFO[state.mode].label}</span>
        {state.questionNumber > 0 && (
          <span>
            · Question {Math.min(state.questionNumber, state.questionTotal)} of{' '}
            {state.questionTotal}
          </span>
        )}
        {state.liveSuggestions && <span>· Live suggestions on</span>}
      </div>

      <Card>
        <p className="text-label font-medium text-accent">
          {kind === 'followup' ? 'Follow-up' : kind === 'closing' ? 'Interviewer' : 'Question'}
        </p>
        <p className="mt-1 text-title leading-snug">
          {state.current?.text ??
            (state.status === 'thinking' ? 'Getting the first question ready…' : '')}
        </p>
        <p className="mt-3 flex items-center gap-2 text-label text-muted" aria-live="polite">
          {(state.status === 'thinking' || state.status === 'ending') && <Spinner size={14} />}
          {state.status === 'listening' && (
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-danger" />
          )}
          {state.status === 'error' ? (
            <span className="text-danger">{state.error}</span>
          ) : (
            STATUS_TEXT[state.status]
          )}
        </p>
      </Card>

      {state.status === 'listening' && (
        <Card title="What I’m hearing">
          <p className="min-h-12 text-body text-muted">{state.heard || 'Start speaking…'}</p>
        </Card>
      )}
      {note && <p className="text-label text-warning">{note}</p>}

      <div className="flex flex-wrap gap-2">
        {state.status === 'listening' && (
          <PillButton variant="accent" label="Done answering" onClick={() => step('done')} />
        )}
        {(state.status === 'listening' || state.status === 'speaking') && kind !== 'closing' && (
          <PillButton label="Repeat question" onClick={() => step('repeat')} />
        )}
        {state.status === 'listening' && <PillButton label="Skip" onClick={() => step('skip')} />}
        {state.status === 'error' && (
          <PillButton variant="accent" label="Try again" onClick={() => step('retry')} />
        )}
        <span className="flex-1" />
        <DangerButton
          label="End practice"
          subtle
          disabled={state.status === 'ending'}
          onClick={() =>
            void bridge()
              .invoke('practice:end')
              .catch(() => {})
          }
        />
      </div>
    </div>
  )
}

export function PracticePage() {
  const state = usePracticeState()
  const voices = useVoiceSettings()
  const note = useInterviewerVoice(state, voices.voice, voices.hasOpenAi)
  const running = state.sessionId !== null
  return (
    <div className="overlay-scroll flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-8 py-6">
      <header>
        <h1 className="text-heading font-semibold">Practice</h1>
        <p className="mt-1 text-body text-muted">
          A mock interview out loud: the AI interviewer asks, you answer, and you get the same
          debrief as after a real session.
        </p>
      </header>
      {running ? (
        <Running state={state} note={note} />
      ) : (
        <>
          {state.lastSessionId && (
            <p className="max-w-2xl rounded-control bg-accent/10 px-3 py-2 text-body">
              Practice finished. Your report and debrief opened in a new window.{' '}
              <button
                type="button"
                className="cp-focus text-accent hover:underline"
                onClick={() =>
                  void bridge().invoke('window:openReport', { sessionId: state.lastSessionId! })
                }
              >
                Open it again
              </button>
            </p>
          )}
          <Setup voices={voices} />
        </>
      )}
    </div>
  )
}
