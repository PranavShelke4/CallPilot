import { useEffect, useState } from 'react'
import type { CloudState } from '@shared/cloud'
import { bridge } from '../lib/bridge'

const WARN_MINUTES = 5

/**
 * CallPilot cloud: when the listening session has 5 minutes of credit left, warns and offers
 * Extend (one credit, 60 more minutes) and Auto-extend.
 */
export function CloudTimeBanner() {
  const [state, setState] = useState<CloudState | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void bridge()
      .invoke('cloud:getState')
      .then(setState)
      .catch(() => {})
    const off = bridge().on('cloud:state', setState)
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [])

  const session = state?.mode === 'cloud' ? state.credits?.session : null
  if (!session?.endsAt) return null
  const left = (Date.parse(session.endsAt) - now) / 60_000
  if (left > WARN_MINUTES) return null
  const credits = state?.credits?.credits ?? 0
  const auto = state?.credits?.autoExtend ?? false
  const mins = Math.max(0, Math.ceil(left))

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-md border border-amber-400/30 bg-amber-400/15 px-2 py-1.5 text-[11px] text-amber-100"
    >
      <span className="flex-1">
        {mins} min of credit left{auto && credits > 0 ? ' · Auto-extend will add 60 min' : ''}
      </span>
      {credits > 0 ? (
        <button
          type="button"
          className="no-drag rounded px-1.5 py-0.5 font-medium hover:bg-amber-400/20"
          onClick={() =>
            void bridge()
              .invoke('cloud:extend')
              .then(() => setError(null))
              .catch((e: unknown) =>
                setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
              )
          }
        >
          Extend (1 credit)
        </button>
      ) : (
        <button
          type="button"
          className="no-drag rounded px-1.5 py-0.5 font-medium hover:bg-amber-400/20"
          onClick={() => void bridge().invoke('window:openSettings')}
        >
          Buy credits
        </button>
      )}
      <label className="no-drag flex items-center gap-1">
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) =>
            void bridge().invoke('cloud:setAutoExtend', { enabled: e.target.checked })
          }
        />
        Auto-extend
      </label>
      {error && <span className="w-full text-red-200">{error}</span>}
    </div>
  )
}
