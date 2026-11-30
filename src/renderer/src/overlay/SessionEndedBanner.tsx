import { useEffect, useState } from 'react'
import type { SessionInfo } from '@shared/sessions'
import { bridge } from '../lib/bridge'

/**
 * Under the top bar when CallPilot isn't listening: after End ("Session ended", Start opens a
 * new one) or while paused / not started yet (Resume keeps the same session).
 */
export function SessionEndedBanner() {
  const [session, setSession] = useState<SessionInfo | null>(null)
  const [listening, setListening] = useState(true)
  useEffect(() => {
    void bridge()
      .invoke('session:get')
      .then(setSession)
      .catch(() => {})
    void bridge()
      .invoke('listening:get')
      .then(setListening)
      .catch(() => {})
    const offs = [
      bridge().on('session:started', setSession),
      bridge().on('listening:changed', ({ listening }) => setListening(listening))
    ]
    return () => offs.forEach((off) => off())
  }, [])
  if (listening || !session) return null
  const ended = !!session.endedAt
  return (
    <div
      role="status"
      className="no-drag flex shrink-0 items-center gap-2 rounded-xl border border-white/10 bg-white/5 py-1.5 pr-1.5 pl-3 text-[11px] text-neutral-300"
    >
      <span className="h-2 w-2 shrink-0 rounded-full bg-neutral-500" />
      <span className="flex-1">
        {ended
          ? 'Session ended. Its answers stay here; notes are saved to Sessions.'
          : 'Not listening. The session stays open.'}
      </span>
      <button
        type="button"
        onClick={() => void bridge().invoke('listening:set', { listening: true })}
        className="rounded-lg bg-white/10 px-2.5 py-1 font-medium text-neutral-100 hover:bg-white/20"
      >
        {ended ? 'Start new session' : 'Resume listening'}
      </button>
    </div>
  )
}
