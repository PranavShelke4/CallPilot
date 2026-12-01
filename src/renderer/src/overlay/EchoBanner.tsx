import { useEffect, useState } from 'react'
import { bridge } from '../lib/bridge'

/**
 * Echo guard hint: the mic is picking up the meeting from the speakers, so those "Me" frames
 * are being dropped. Dismissing hides it until the echo clears and comes back.
 */
export function EchoBanner() {
  const [detected, setDetected] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    void bridge()
      .invoke('audio:getEcho')
      .then((s) => setDetected(s.detected))
      .catch(() => {})
    return bridge().on('audio:echoChanged', ({ detected: next }) => {
      setDetected(next)
      if (!next) setDismissed(false) // a later echo shows the hint again
    })
  }, [])

  if (!detected || dismissed) return null
  return (
    <div
      role="status"
      className="no-drag flex shrink-0 items-center gap-2 rounded-md border border-amber-400/30 bg-amber-400/15 px-2 py-1.5 text-[11px] text-amber-100"
    >
      <span className="flex-1">
        Your mic is picking up the speakers, so that audio isn&rsquo;t transcribed as
        &ldquo;Me&rdquo;. Use headphones for a clean transcript.
      </span>
      <button
        type="button"
        className="rounded px-1.5 py-0.5 font-medium hover:bg-amber-400/20"
        onClick={() => setDismissed(true)}
      >
        Dismiss
      </button>
    </div>
  )
}
