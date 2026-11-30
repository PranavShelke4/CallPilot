import { useEffect, useState } from 'react'
import type { StealthInfo } from '@shared/stealth'
import { bridge } from '../lib/bridge'

/**
 * Warns when this Windows build can't exclude the overlay from capture (older than 19041):
 * with stealth on it shows as a black box in screen shares instead of being hidden.
 */
export function StealthWarning() {
  const [info, setInfo] = useState<StealthInfo | null>(null)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    const refresh = () =>
      void bridge()
        .invoke('stealth:getInfo')
        .then(setInfo)
        .catch(() => {})
    refresh()
    return bridge().on('settings:changed', refresh)
  }, [])

  if (dismissed || !info || info.captureExclusion !== 'black-box') return null
  return (
    <div
      role="alert"
      className="no-drag flex shrink-0 items-start gap-2 rounded-xl border border-amber-300/30 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-100"
    >
      <span className="flex-1">
        Stealth isn&apos;t supported on this Windows build ({info.windowsBuild}): the overlay shows
        as a black box in screen shares. Update to Windows 10 version 2004 or later to hide it.
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        className="rounded px-1 text-amber-200 hover:bg-white/10"
      >
        ×
      </button>
    </div>
  )
}
