import { useEffect, useState } from 'react'
import type { SessionInfo } from '@shared/sessions'
import { bridge } from '../lib/bridge'
import { formatElapsed } from '../lib/time'

/** Session title and a running timer, in the overlay header. */
export function SessionBadge() {
  const [session, setSession] = useState<SessionInfo | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    void bridge()
      .invoke('session:get')
      .then(setSession)
      .catch(() => {})
    const off = bridge().on('session:started', setSession)
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [])

  if (!session) return null
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 text-[11px] text-neutral-400"
      title={session.title}
    >
      <span className="max-w-36 truncate">{session.title}</span>
      <span className="tabular-nums text-neutral-500">
        {formatElapsed(now - Date.parse(session.startedAt))}
      </span>
    </span>
  )
}
