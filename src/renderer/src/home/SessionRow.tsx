import { useState } from 'react'
import {
  companyDomain,
  companyLogoUrl,
  formatDuration,
  letterAvatar,
  SESSION_TYPE_LABELS,
  type HomeSession
} from '@shared/home'
import { cx, PillButton } from '@ui'
import { bridge } from '../lib/bridge'

/** Company favicon, or a letter avatar when there's none (or it fails to load). */
export function CompanyLogo({ company, domain }: { company: string; domain: string }) {
  const [failed, setFailed] = useState(false)
  const url = companyLogoUrl(companyDomain(company, domain))
  const avatar = letterAvatar(company || '?')
  if (url && !failed) {
    return (
      <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-card bg-white">
        <img
          src={url}
          alt=""
          width={28}
          height={28}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          // The favicon service returns a tiny default globe for unknown domains: treat as failed.
          onLoad={(e) => e.currentTarget.naturalWidth < 20 && setFailed(true)}
        />
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className="grid h-10 w-10 shrink-0 place-items-center rounded-card text-title font-semibold text-white"
      style={{ background: `hsl(${avatar.hue} 55% 42%)` }}
    >
      {avatar.letter}
    </span>
  )
}

const STATUS: Record<HomeSession['status'], { label: string; className: string }> = {
  ready: { label: 'Ready to start', className: 'bg-success/15 text-success' },
  live: { label: 'Live', className: 'bg-danger/15 text-danger' },
  ended: { label: 'Ended', className: 'bg-hover text-muted' }
}

function when(session: HomeSession): string {
  const iso =
    session.status === 'ended'
      ? (session.endedAt ?? session.createdAt)
      : session.status === 'live'
        ? (session.startedAt ?? session.createdAt)
        : session.scheduledAt
  if (!iso) return 'Not scheduled'
  const d = new Date(iso)
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

/**
 * One session. Ready: click to show Start / Edit. Ended: click opens the report. Live: it's
 * running in the overlay.
 */
export function SessionRow({ session }: { session: HomeSession }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const status = STATUS[session.status]
  const name = session.company || session.title || 'Untitled session'
  const detail = [session.role, session.round].filter(Boolean).join(' · ')

  const onClick = () => {
    if (session.status === 'ended') {
      void bridge().invoke('window:openReport', { sessionId: session.id })
    } else if (session.status === 'ready') {
      setOpen((o) => !o)
    }
  }
  const start = () => {
    setStarting(true)
    setError(null)
    bridge()
      .invoke('home:startSession', { id: session.id })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
      )
      .finally(() => setStarting(false))
  }

  return (
    <li className="rounded-card border border-glass-border bg-glass transition-colors hover:bg-glass-strong">
      <button
        type="button"
        onClick={onClick}
        aria-expanded={session.status === 'ready' ? open : undefined}
        className="cp-focus grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto_auto_auto] items-center gap-4 rounded-card px-4 py-3 text-left"
      >
        <CompanyLogo company={name} domain={session.companyDomain} />
        <span className="min-w-0">
          <span className="block truncate text-body font-semibold text-fg">{name}</span>
          <span className="block truncate text-label text-muted">{detail || 'No role set'}</span>
        </span>
        <span className="rounded-pill bg-keycap px-2 py-0.5 text-caption text-keycap-fg">
          {SESSION_TYPE_LABELS[session.type]}
        </span>
        <span className="w-36 text-right text-label text-muted tabular-nums">{when(session)}</span>
        <span className="w-14 text-right text-label text-muted tabular-nums">
          {formatDuration(session.durationS)}
        </span>
        <span
          className={cx(
            'w-28 rounded-pill px-2.5 py-1 text-center text-caption font-semibold',
            status.className
          )}
        >
          {status.label}
        </span>
      </button>
      {open && session.status === 'ready' && (
        <div className="flex items-center gap-2 border-t border-glass-border px-4 py-3">
          <PillButton
            variant="accent"
            label={starting ? 'Starting…' : 'Start'}
            loading={starting}
            onClick={start}
          />
          <PillButton
            label="Edit"
            onClick={() => void bridge().invoke('window:openWizard', { sessionId: session.id })}
          />
          <span className="text-label text-muted">
            Start opens the overlay and begins listening.
          </span>
          {error && (
            <span role="alert" className="ml-auto text-label text-danger">
              {error}
            </span>
          )}
        </div>
      )}
    </li>
  )
}
