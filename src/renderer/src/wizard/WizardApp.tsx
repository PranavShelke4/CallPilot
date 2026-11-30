/**
 * New / edit session. A first, single-page version of the wizard: what the session is and who
 * it's with, an optional time, the job description and instructions. Saved sessions show on
 * Home as "Ready to start". `?id=` edits a planned session.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  SESSION_TYPE_LABELS,
  SESSION_TYPES,
  type PlannedSessionInput,
  type SessionType
} from '@shared/home'
import type { ThemeSetting } from '@shared/tokens'
import { Card, PillButton, Segmented, TextArea, useAppearance } from '@ui'
import { bridge } from '../lib/bridge'
import { ResumePicker } from '../resumes/ResumePicker'

const editId = new URLSearchParams(location.search).get('id')

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-label font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-caption text-subtle">{hint}</span>}
    </label>
  )
}

const INPUT =
  'cp-focus h-9 rounded-control border border-glass-border bg-glass-strong px-3 text-body text-fg placeholder:text-subtle'

/** ISO -> the value a datetime-local input wants (local time). */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function WizardApp() {
  const [theme, setTheme] = useState<ThemeSetting>()
  useAppearance(theme, 14)
  const [form, setForm] = useState<PlannedSessionInput>({
    type: 'interview',
    company: '',
    role: ''
  })
  const [when, setWhen] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then((s) => {
        setTheme(s.theme)
        setForm((f) => ({ ...f, language: s.transcriptionLanguage }))
      })
      .catch(() => setTheme('dark'))
    if (editId) {
      void bridge()
        .invoke('home:getSession', { id: editId })
        .then((input) => {
          if (!input) return setError('That session no longer exists.')
          setForm(input)
          setWhen(toLocalInput(input.scheduledAt))
        })
        .catch(() => {})
    }
  }, [])

  const pickResume = useCallback(
    (resumeId: string | null) => setForm((f) => ({ ...f, resumeId })),
    []
  )
  const set = <K extends keyof PlannedSessionInput>(key: K, value: PlannedSessionInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }))

  /** Saves the session; `start`: and starts it now (the overlay opens and listens). */
  const save = (start = false) => {
    if (!form.company.trim() && !form.role.trim()) {
      setError('Add at least a company or a role.')
      return
    }
    setSaving(true)
    setError(null)
    const input = { ...form, scheduledAt: when ? new Date(when).toISOString() : null }
    const request = editId
      ? bridge()
          .invoke('home:updateSession', { id: editId, input })
          .then(() => editId)
      : bridge()
          .invoke('home:createSession', input)
          .then((r) => r.id)
    request
      .then(async (id) => {
        if (start) await bridge().invoke('home:startSession', { id })
        void bridge().invoke('window:closeSelf')
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
      )
      .finally(() => setSaving(false))
  }

  return (
    <div className="flex h-screen flex-col bg-canvas font-ui text-fg">
      <main className="overlay-scroll flex-1 overflow-y-auto px-8 py-6">
        <h1 className="text-heading font-semibold">{editId ? 'Edit session' : 'New session'}</h1>
        <p className="mt-1 text-body text-muted">
          It shows on Home as Ready to start. Start it there when the call begins.
        </p>

        <div className="mt-6 grid max-w-3xl gap-4">
          <Card title="The session">
            <div className="grid gap-4">
              <Segmented<SessionType>
                label="Session type"
                value={form.type}
                onChange={(type) => set('type', type)}
                options={SESSION_TYPES.map((t) => ({ value: t, label: SESSION_TYPE_LABELS[t] }))}
              />
              <div className="grid grid-cols-2 gap-4">
                <Field label="Company">
                  <input
                    className={INPUT}
                    value={form.company}
                    onChange={(e) => set('company', e.target.value)}
                    placeholder="Stripe"
                  />
                </Field>
                <Field label="Company website" hint="For the logo. Leave empty to guess it.">
                  <input
                    className={INPUT}
                    value={form.companyDomain ?? ''}
                    onChange={(e) => set('companyDomain', e.target.value)}
                    placeholder="stripe.com"
                  />
                </Field>
                <Field label="Role">
                  <input
                    className={INPUT}
                    value={form.role}
                    onChange={(e) => set('role', e.target.value)}
                    placeholder="Senior Software Engineer"
                  />
                </Field>
                <Field label="Round">
                  <input
                    className={INPUT}
                    value={form.round ?? ''}
                    onChange={(e) => set('round', e.target.value)}
                    placeholder="Onsite 2 · System design"
                  />
                </Field>
                <Field label="When" hint="Optional.">
                  <input
                    type="datetime-local"
                    className={INPUT}
                    value={when}
                    onChange={(e) => setWhen(e.target.value)}
                  />
                </Field>
              </div>
            </div>
          </Card>

          <Card title="Resume" description="Answers use your background from it.">
            <ResumePicker
              value={form.resumeId ?? null}
              onChange={pickResume}
              selectDefault={!editId}
            />
          </Card>

          <Card title="Context" description="Used to prepare and to answer during the call.">
            <div className="grid gap-4">
              <TextArea
                label="Job description"
                value={form.jdText ?? ''}
                onChange={(v) => set('jdText', v)}
                maxLength={50_000}
                rows={6}
                placeholder="Paste the job description"
              />
              <TextArea
                label="Instructions for the AI"
                value={form.instructions ?? ''}
                onChange={(v) => set('instructions', v)}
                maxLength={5_000}
                rows={3}
                placeholder="e.g. Keep answers short; mention my payments experience"
              />
            </div>
          </Card>
        </div>
      </main>
      <footer className="flex items-center justify-end gap-2 border-t border-glass-border px-8 py-4">
        {error && (
          <span role="alert" className="mr-auto text-label text-danger">
            {error}
          </span>
        )}
        <PillButton label="Cancel" onClick={() => void bridge().invoke('window:closeSelf')} />
        <PillButton
          label={editId ? 'Save' : 'Save for later'}
          disabled={saving}
          onClick={() => save(false)}
        />
        <PillButton
          variant="accent"
          label={editId ? 'Save and start' : 'Start now'}
          loading={saving}
          onClick={() => save(true)}
        />
      </footer>
    </div>
  )
}
