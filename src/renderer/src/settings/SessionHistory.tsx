import { useCallback, useEffect, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { SessionDetail, SessionSummary } from '@shared/sessions'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const button =
  'rounded-md border border-glass-border px-2.5 py-1 text-xs font-medium hover:bg-hover disabled:opacity-50'
const plugins = [remarkGfm]

const duration = (s: number | null) =>
  s === null ? '' : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`
const when = (iso: string) =>
  new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
const offset = (ms: number) => {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function Detail({
  id,
  onBack,
  onDeleted
}: {
  id: string
  onBack: () => void
  onDeleted: () => void
}) {
  const [detail, setDetail] = useState<SessionDetail | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)

  useEffect(() => {
    void bridge()
      .invoke('history:detail', { id })
      .then(setDetail)
      .catch((e: unknown) => setStatus(message(e)))
  }, [id])

  const act = async (label: string, run: () => Promise<string | null>) => {
    setStatus(`${label}…`)
    try {
      setStatus(await run())
    } catch (e) {
      setStatus(message(e))
    }
  }

  if (!detail) return <p className="text-xs text-muted">{status ?? 'Loading…'}</p>

  return (
    <div>
      <button type="button" onClick={onBack} className="text-xs text-muted hover:underline">
        ← All sessions
      </button>
      <h3 className="mt-2 text-base font-semibold">{detail.title}</h3>
      <p className="text-xs text-muted">
        {when(detail.createdAt)} · {detail.mode}
        {detail.company ? ` · ${detail.company}` : ''}
        {detail.durationS !== null ? ` · ${duration(detail.durationS)}` : ''}
        {detail.documents.length ? ` · ${detail.documents.join(', ')}` : ''}
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className={button}
          onClick={() =>
            void act('Copying', async () => {
              await bridge().invoke('clipboard:writeText', {
                text: await bridge().invoke('history:markdown', { id })
              })
              return 'Copied as Markdown'
            })
          }
        >
          Copy
        </button>
        <button
          type="button"
          className={button}
          onClick={() =>
            void act('Saving', async () =>
              (await bridge().invoke('history:exportMarkdown', { id })).saved
                ? 'Saved Markdown file'
                : null
            )
          }
        >
          Export Markdown
        </button>
        <button
          type="button"
          className={button}
          onClick={() =>
            void act('Saving', async () => {
              const markdown = await bridge().invoke('history:markdown', { id })
              const html = renderToStaticMarkup(
                <Markdown remarkPlugins={plugins}>{markdown}</Markdown>
              )
              return (await bridge().invoke('history:exportPdf', { id, html })).saved
                ? 'Saved PDF'
                : null
            })
          }
        >
          Export PDF
        </button>
        {confirm ? (
          <span className="flex items-center gap-1 text-xs">
            Delete everything for this session?
            <button
              type="button"
              className="rounded-md bg-danger px-2 py-1 font-medium text-white hover:bg-danger-hover"
              onClick={() =>
                void act('Deleting', async () => {
                  await bridge().invoke('history:delete', { id })
                  onDeleted()
                  return null
                })
              }
            >
              Delete
            </button>
            <button type="button" className={button} onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            className={`${button} text-danger`}
            onClick={() => setConfirm(true)}
          >
            Delete…
          </button>
        )}
      </div>
      {status && <p className="mt-2 text-xs text-muted">{status}</p>}

      <h4 className="mt-4 text-sm font-semibold">Notes</h4>
      <div className="session-md mt-1 text-sm">
        {detail.notes ? (
          <Markdown remarkPlugins={plugins}>{detail.notes}</Markdown>
        ) : (
          <p className="text-xs text-muted">
            No notes (end a session with &ldquo;End&rdquo; to get them).
          </p>
        )}
      </div>

      {detail.answers.length > 0 && (
        <>
          <h4 className="mt-4 text-sm font-semibold">Answers ({detail.answers.length})</h4>
          <ul className="mt-1 space-y-2 text-xs">
            {detail.answers.map((a, i) => (
              <li key={i} className="rounded-md bg-glass p-2">
                <p className="font-medium">{a.question || '(no question)'}</p>
                <p className="mt-1 whitespace-pre-wrap text-fg">{a.answer}</p>
              </li>
            ))}
          </ul>
        </>
      )}

      <h4 className="mt-4 text-sm font-semibold">Transcript</h4>
      {detail.segments.length ? (
        <ul className="mt-1 max-h-80 space-y-1 overflow-y-auto text-xs">
          {detail.segments.map((s, i) => (
            <li key={i}>
              <span className="text-subtle tabular-nums">{offset(s.startMs)} </span>
              <span
                className={
                  s.speaker === 'me' ? 'font-medium text-muted' : 'font-medium text-accent'
                }
              >
                {s.speaker === 'me' ? 'Me' : 'Them'}
              </span>{' '}
              {s.text}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-xs text-muted">No transcript saved.</p>
      )}
    </div>
  )
}

/** Settings > Sessions: past sessions, their notes and the privacy settings. */
export function SessionHistory({
  settings,
  update,
  showPrivacy = true
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
  /** The Settings window shows the privacy controls as its own rows. */
  showPrivacy?: boolean
}) {
  const [query, setQuery] = useState('')
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [days, setDays] = useState(String(settings?.autoDeleteDays ?? 0))

  const load = useCallback((q: string) => {
    void bridge()
      .invoke('history:list', { query: q })
      .then((list) => {
        setSessions(list)
        setError(null)
      })
      .catch((e: unknown) => setError(message(e)))
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => load(query), 250)
    return () => clearTimeout(timer)
  }, [query, load])

  return (
    <section className="rounded-card border border-glass-border bg-surface p-5">
      <h2 className="text-sm font-semibold text-fg">Past sessions</h2>
      {open ? (
        <div className="mt-3">
          <Detail
            id={open}
            onBack={() => setOpen(null)}
            onDeleted={() => {
              setOpen(null)
              load(query)
            }}
          />
        </div>
      ) : (
        <>
          <input
            className="mt-3 w-full rounded-md border border-glass-border px-2 py-1 text-sm"
            placeholder="Search titles, companies, notes and transcripts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {error && <p className="mt-2 text-xs text-warning">{error}</p>}
          <ul className="mt-2 divide-y divide-glass-border">
            {sessions?.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setOpen(s.id)}
                  className="flex w-full items-center justify-between gap-3 py-2 text-left hover:bg-glass"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{s.title}</span>
                    <span className="block text-xs text-muted">
                      {when(s.createdAt)} · {s.mode}
                      {s.company ? ` · ${s.company}` : ''}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-subtle">
                    {duration(s.durationS)}
                    {s.hasNotes ? ' · notes' : ''}
                  </span>
                </button>
              </li>
            ))}
            {sessions?.length === 0 && (
              <li className="py-2 text-xs text-muted">
                {query ? 'No matches.' : 'No sessions yet.'}
              </li>
            )}
          </ul>
        </>
      )}

      {showPrivacy && (
        <>
          <h3 className="mt-5 text-sm font-medium">Privacy</h3>
          <label className="mt-2 flex items-start justify-between gap-6 text-sm">
            <span>
              Save transcripts
              <span className="mt-0.5 block text-xs text-muted">
                Off: only answers and notes are kept, not what was said.
              </span>
            </span>
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 accent-[var(--cp-accent)]"
              checked={settings?.saveTranscripts ?? true}
              disabled={!settings}
              onChange={(e) => void update({ saveTranscripts: e.target.checked })}
            />
          </label>
          <label className="mt-3 flex items-center justify-between gap-6 text-sm">
            <span>
              Delete sessions after
              <span className="mt-0.5 block text-xs text-muted">
                Days; 0 keeps them. Checked at startup and twice a day.
              </span>
            </span>
            <span className="flex items-center gap-1">
              <input
                type="number"
                min={0}
                max={3650}
                className="w-20 rounded-md border border-glass-border px-2 py-1 text-sm"
                value={days}
                disabled={!settings}
                onChange={(e) => setDays(e.target.value)}
                onBlur={() => {
                  const value = Math.max(0, Math.min(3650, Math.round(Number(days) || 0)))
                  setDays(String(value))
                  if (settings && value !== settings.autoDeleteDays)
                    void update({ autoDeleteDays: value })
                }}
              />
              days
            </span>
          </label>
        </>
      )}
    </section>
  )
}
