import { useEffect, useState } from 'react'
import { SESSION_MODE_LABELS, SESSION_MODES, type SessionMode } from '@shared/answers'
import { effectiveModel, LLM_CONFIG } from '@shared/llmModels'
import {
  MAX_SESSION_FILE_BYTES,
  MAX_SESSION_FILES,
  type DbStatus,
  type SessionInfo
} from '@shared/sessions'
import { TRANSCRIPTION_LANGUAGES } from '@shared/transcript'
import type { AppSettings } from '@shared/types'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const MODE_TITLES: Record<SessionMode, string> = {
  interview: 'Interview',
  sales: 'Sales call',
  'client-meeting': 'Client meeting',
  general: 'General'
}

function DbStatusLine() {
  const [status, setStatus] = useState<DbStatus | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('db:status')
      .then(setStatus)
      .catch(() => setStatus(null))
  }, [])
  if (!status) return null
  const text =
    status.state === 'connected'
      ? 'Session history is saved to MongoDB.'
      : status.state === 'not-configured'
        ? 'Session history is not saved: add a MongoDB connection string under API keys.'
        : status.state === 'connecting'
          ? 'Connecting to MongoDB…'
          : `Session history is not being saved: ${status.message}.`
  const tone =
    status.state === 'connected'
      ? 'text-emerald-700'
      : status.state === 'error'
        ? 'text-red-600'
        : 'text-neutral-500'
  return <p className={`mt-1 text-xs ${tone}`}>{text}</p>
}

const field =
  'w-full rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm disabled:opacity-50'

/** Settings > Sessions: start a session with its details and documents. */
export function NewSessionForm({ settings }: { settings: AppSettings | null }) {
  const provider = settings?.llmProvider ?? 'anthropic'
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<SessionMode>(settings?.sessionMode ?? 'general')
  const [company, setCompany] = useState('')
  const [role, setRole] = useState('')
  const [language, setLanguage] = useState(settings?.transcriptionLanguage ?? 'en')
  const [model, setModel] = useState(effectiveModel(provider, settings?.llmModel ?? ''))
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [started, setStarted] = useState<SessionInfo | null>(null)

  const addFiles = (list: FileList | null) => {
    const next = [...files, ...Array.from(list ?? [])]
    const tooBig = next.find((f) => f.size > MAX_SESSION_FILE_BYTES)
    if (tooBig) return setError(`${tooBig.name} is over 20 MB`)
    setError(null)
    setFiles(next.slice(0, MAX_SESSION_FILES))
  }

  const start = async () => {
    setBusy(true)
    setError(null)
    try {
      const payload = await Promise.all(
        files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))
      )
      const info = await bridge().invoke('session:start', {
        setup: {
          title:
            title.trim() || `${MODE_TITLES[mode]}${company.trim() ? ` · ${company.trim()}` : ''}`,
          mode,
          company,
          role,
          language,
          model: model === LLM_CONFIG[provider].defaultModel ? '' : model
        },
        files: payload
      })
      setStarted(info)
      setFiles([])
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">New session</h2>
      <DbStatusLine />

      <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <label className="col-span-2">
          <span className="font-medium">Title</span>
          <input
            className={`${field} mt-1`}
            value={title}
            maxLength={120}
            placeholder="e.g. Backend interview at Acme"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          <span className="font-medium">Mode</span>
          <select
            className={`${field} mt-1`}
            value={mode}
            onChange={(e) => setMode(e.target.value as SessionMode)}
          >
            {SESSION_MODES.map((m) => (
              <option key={m} value={m}>
                {m === 'sales' ? 'Sales call' : SESSION_MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="font-medium">Company</span>
          <input
            className={`${field} mt-1`}
            value={company}
            maxLength={200}
            placeholder="Company name"
            onChange={(e) => setCompany(e.target.value)}
          />
        </label>
        <label className="col-span-2">
          <span className="font-medium">Role / job description</span>
          <textarea
            className={`${field} mt-1`}
            rows={4}
            value={role}
            maxLength={20_000}
            placeholder="Paste the job description, or what the call is about"
            onChange={(e) => setRole(e.target.value)}
          />
        </label>
        <label>
          <span className="font-medium">Language</span>
          <select
            className={`${field} mt-1`}
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
          >
            {TRANSCRIPTION_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="font-medium">Model ({LLM_CONFIG[provider].label})</span>
          <select
            className={`${field} mt-1`}
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            {LLM_CONFIG[provider].models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <div className="col-span-2">
          <span className="font-medium">Documents</span>
          <span className="mt-0.5 block text-xs text-neutral-500">
            PDF, DOCX, TXT or Markdown (up to {MAX_SESSION_FILES}, 20 MB each): resume, job post,
            product notes…
          </span>
          <input
            type="file"
            multiple
            accept=".pdf,.docx,.txt,.md,.markdown"
            className="mt-1 text-xs"
            onChange={(e) => addFiles(e.target.files)}
          />
          {files.length > 0 && (
            <ul className="mt-1 flex flex-wrap gap-1">
              {files.map((f, i) => (
                <li
                  key={`${f.name}-${i}`}
                  className="flex items-center gap-1 rounded bg-neutral-100 px-1.5 py-0.5 text-xs"
                >
                  {f.name}
                  <button
                    type="button"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}
                    className="text-neutral-400 hover:text-neutral-700"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {error && <p className="mt-3 text-xs text-red-600">{error}</p>}
      {started && !error && (
        <p className="mt-3 text-xs text-emerald-700">
          Started &ldquo;{started.title}&rdquo;
          {started.documents.length ? ` with ${started.documents.length} document(s)` : ''}. The
          overlay shows its timer.
        </p>
      )}
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          disabled={busy || !settings}
          onClick={() => void start()}
          className="rounded-md bg-neutral-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
        >
          {busy ? 'Starting…' : 'Start session'}
        </button>
      </div>
    </section>
  )
}
