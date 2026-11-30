/**
 * The session wizard (SPEC B4): a stepper at the top, Back / Next at the bottom, Esc to close
 * (with "Save draft?"). Steps: Basics, Resume, Job description (Deal context for sales and
 * client calls), Style. Leaving step 3 saves the session and starts its prep pack in the
 * background (progress chip at the top). Ends with "Save for later" (ready) or "Start session"
 * (the overlay opens, live). `?id=` edits a planned session.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DEPTHS,
  type Depth,
  DEFAULT_STYLE,
  isDealType,
  needsResume,
  WIZARD_STEPS
} from '@shared/wizard'
import type { LlmProviderId } from '@shared/llmModels'
import type { PrepProgress } from '@shared/prep'
import type { AnswerLength } from '@shared/answers'
import type { ThemeSetting } from '@shared/tokens'
import { cx, GlassPanel, PillButton, Spinner, useAppearance } from '@ui'
import { bridge } from '../lib/bridge'
import { errorText } from '../resumes/useResumes'
import { BasicsStep, DealStep, JobStep, Loading, ResumeStep, StyleStep, type Draft } from './steps'

const editId = new URLSearchParams(location.search).get('id')

const LENGTH_DEPTH: Record<AnswerLength, Depth> = {
  short: 'concise',
  medium: 'standard',
  long: 'expert'
}

/** ISO -> the value a datetime-local input wants (local time). */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function Stepper({
  step,
  labels,
  reachable,
  onPick
}: {
  step: number
  labels: readonly string[]
  reachable: number
  onPick: (i: number) => void
}) {
  return (
    <ol className="flex items-center gap-2" aria-label="Steps">
      {labels.map((label, i) => {
        const state = i < step ? 'done' : i === step ? 'current' : 'next'
        return (
          <li key={label} className="flex items-center gap-2">
            <button
              type="button"
              disabled={i > reachable}
              aria-current={i === step ? 'step' : undefined}
              onClick={() => onPick(i)}
              className="cp-focus flex items-center gap-2 rounded-pill px-2 py-1 disabled:cursor-default"
            >
              <span
                className={cx(
                  'grid h-7 w-7 place-items-center rounded-full text-label font-semibold',
                  state === 'done' && 'bg-success/20 text-success',
                  state === 'current' && 'bg-accent text-accent-fg',
                  state === 'next' && 'bg-hover text-muted'
                )}
              >
                {state === 'done' ? '✓' : i + 1}
              </span>
              <span
                className={cx(
                  'text-label',
                  state === 'current' ? 'font-semibold text-fg' : 'text-muted'
                )}
              >
                {label}
              </span>
            </button>
            {i < labels.length - 1 && <span className="h-px w-8 bg-glass-border" aria-hidden />}
          </li>
        )
      })}
    </ol>
  )
}

function PrepChip({ progress }: { progress: PrepProgress | null }) {
  if (!progress) return null
  const running = progress.state === 'queued' || progress.state === 'running'
  return (
    <span
      role="status"
      className={cx(
        'flex items-center gap-2 rounded-pill px-3 py-1 text-caption font-medium',
        progress.state === 'done' && 'bg-success/15 text-success',
        progress.state === 'error' && 'bg-danger/15 text-danger',
        running && 'bg-accent/15 text-accent'
      )}
      title={progress.message}
    >
      {running && <Spinner size={12} className="text-accent" />}
      {progress.state === 'running'
        ? `${progress.message} ${Math.round(progress.progress * 100)}%`
        : progress.message}
    </span>
  )
}

export function WizardApp() {
  const [theme, setTheme] = useState<ThemeSetting>()
  useAppearance(theme, 14)
  const [provider, setProvider] = useState<LlmProviderId>('anthropic')
  const [draft, setDraftState] = useState<Draft | null>(null)
  const [when, setWhen] = useState('')
  const [step, setStep] = useState(0)
  const [reachable, setReachable] = useState(0)
  const [savedId, setSavedId] = useState<string | null>(editId)
  const [busy, setBusy] = useState<'save' | 'start' | 'next' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const [prep, setPrep] = useState<PrepProgress | null>(null)
  const dirty = useRef(false)

  // Load: settings (defaults, theme, provider) and, when editing, the planned session.
  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then(async (s) => {
        setTheme(s.theme)
        setProvider(s.llmProvider)
        const base: Draft = {
          type: 'interview',
          company: '',
          role: '',
          round: '',
          language: s.transcriptionLanguage,
          interviewers: [],
          resumeId: null,
          jdText: '',
          jd: null,
          deal: null,
          style: {
            ...DEFAULT_STYLE,
            format: s.answerFormat,
            depth: DEPTHS.includes(LENGTH_DEPTH[s.answerLength])
              ? LENGTH_DEPTH[s.answerLength]
              : 'standard',
            tone: s.answerTone,
            codingLanguage: s.codingLanguage,
            autoAnswer: s.autoAnswer
          }
        }
        if (!editId) return setDraftState(base)
        const input = await bridge().invoke('home:getSession', { id: editId })
        if (!input) {
          setError('That session no longer exists.')
          return setDraftState(base)
        }
        setDraftState({ ...base, ...input, style: input.style ?? base.style })
        setWhen(toLocalInput(input.scheduledAt))
        setReachable(WIZARD_STEPS.length - 1)
      })
      .catch(() => setTheme('dark'))
  }, [])

  // Prep pack progress for this session.
  useEffect(() => {
    if (!savedId) return
    void bridge()
      .invoke('prep:status', { sessionId: savedId })
      .then((p) => p && setPrep(p))
      .catch(() => {})
    return bridge().on('prep:progress', (p) => {
      if (p.sessionId === savedId) setPrep(p)
    })
  }, [savedId])

  const set = useCallback((patch: Partial<Draft>) => {
    dirty.current = true
    setDraftState((d) => (d ? { ...d, ...patch } : d))
  }, [])

  /** Creates or updates the session (status "ready"). Returns its id. */
  const save = useCallback(async (): Promise<string> => {
    if (!draft) throw new Error('Not loaded yet')
    const input = { ...draft, scheduledAt: when ? new Date(when).toISOString() : null }
    if (savedId) {
      await bridge().invoke('home:updateSession', { id: savedId, input })
      return savedId
    }
    const { id } = await bridge().invoke('home:createSession', input)
    setSavedId(id)
    return id
  }, [draft, when, savedId])

  const close = () => void bridge().invoke('window:closeSelf')

  // Esc: close, asking "Save draft?" when there are unsaved changes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (confirmClose) setConfirmClose(false)
      else if (dirty.current) setConfirmClose(true)
      else close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmClose])

  if (!draft) {
    return (
      <div className="h-screen bg-canvas">
        <Loading />
      </div>
    )
  }

  const deal = isDealType(draft.type)
  const labels = WIZARD_STEPS.map((l, i) => (i === 2 && deal ? 'Deal context' : l))
  const blocker =
    step === 0 && !draft.company.trim()
      ? 'Add the company name.'
      : step === 1 && needsResume(draft.type) && !draft.resumeId
        ? 'Interviews need a resume: pick or upload one.'
        : null

  const run = async (kind: 'save' | 'start' | 'next', fn: () => Promise<void>) => {
    setBusy(kind)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const next = () =>
    void run('next', async () => {
      if (step === 2) {
        // Step 3 done: save, and prepare in the background.
        const id = await save()
        dirty.current = false
        setPrep(await bridge().invoke('prep:start', { sessionId: id }))
      }
      const to = step + 1
      setStep(to)
      setReachable((r) => Math.max(r, to))
    })

  const finish = (start: boolean) =>
    void run(start ? 'start' : 'save', async () => {
      const id = await save()
      dirty.current = false
      if (start) await bridge().invoke('home:startSession', { id })
      close()
    })

  const discard = async () => {
    // A session this wizard created (at step 3) is removed; edits to an existing one are dropped.
    if (savedId && !editId) {
      await bridge()
        .invoke('history:delete', { id: savedId })
        .catch(() => {})
    }
    close()
  }

  return (
    <div className="flex h-screen flex-col bg-canvas font-ui text-fg">
      <header className="flex flex-wrap items-center gap-4 border-b border-glass-border px-8 py-4">
        <h1 className="text-title font-semibold">{editId ? 'Edit session' : 'New session'}</h1>
        <Stepper step={step} labels={labels} reachable={reachable} onPick={setStep} />
        <span className="flex-1" />
        <PrepChip progress={prep} />
      </header>

      <main className="overlay-scroll flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-4xl">
          {step === 0 && (
            <BasicsStep
              draft={draft}
              set={set}
              when={when}
              setWhen={(v) => {
                dirty.current = true
                setWhen(v)
              }}
            />
          )}
          {step === 1 && <ResumeStep draft={draft} set={set} isNew={!editId} />}
          {step === 2 &&
            (deal ? <DealStep draft={draft} set={set} /> : <JobStep draft={draft} set={set} />)}
          {step === 3 && <StyleStep draft={draft} set={set} provider={provider} />}
        </div>
      </main>

      <footer className="flex items-center gap-2 border-t border-glass-border px-8 py-4">
        <PillButton
          label="Back"
          disabled={step === 0 || !!busy}
          onClick={() => setStep(step - 1)}
        />
        <span
          className={cx('ml-2 flex-1 text-label', error ? 'text-danger' : 'text-muted')}
          role={error ? 'alert' : undefined}
        >
          {error ??
            blocker ??
            (step === 2 ? 'Next saves the session and starts preparing it.' : 'Esc to close')}
        </span>
        {step < WIZARD_STEPS.length - 1 ? (
          <PillButton
            variant="accent"
            label="Next"
            disabled={!!blocker}
            loading={busy === 'next'}
            onClick={next}
          />
        ) : (
          <>
            <PillButton
              label="Save for later"
              disabled={!!busy}
              loading={busy === 'save'}
              onClick={() => finish(false)}
            />
            <PillButton
              variant="accent"
              label="Start session"
              disabled={!!busy}
              loading={busy === 'start'}
              onClick={() => finish(true)}
            />
          </>
        )}
      </footer>

      {confirmClose && (
        <div
          className="fixed inset-0 z-40 grid place-items-center bg-black/50 p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Save draft?"
        >
          <GlassPanel strong className="w-full max-w-sm">
            <h2 className="text-title font-semibold">Save draft?</h2>
            <p className="mt-1 text-body text-muted">
              Keep what you entered as a session that is ready to start, or discard it.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <PillButton label="Keep editing" onClick={() => setConfirmClose(false)} />
              <PillButton label="Discard" onClick={() => void discard()} />
              <PillButton
                variant="accent"
                label="Save draft"
                disabled={!draft.company.trim()}
                loading={busy === 'save'}
                onClick={() => {
                  setConfirmClose(false)
                  finish(false)
                }}
              />
            </div>
            {!draft.company.trim() && (
              <p className="mt-2 text-caption text-subtle">Add a company name to save a draft.</p>
            )}
          </GlassPanel>
        </div>
      )}
    </div>
  )
}
