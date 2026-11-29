import { useEffect, useState } from 'react'
import { bridge } from '../lib/bridge'

/**
 * Solid magenta fill shown for a moment during the Stealth Test capture. If content
 * protection fails, this color shows up in the screen capture and the test fails.
 */
export function StealthMarker() {
  const [visible, setVisible] = useState(false)

  useEffect(() => bridge().on('overlay:stealthMarker', ({ visible }) => setVisible(visible)), [])

  if (!visible) return null
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#ff00ff] text-sm font-semibold text-white"
    >
      CallPilot stealth test
    </div>
  )
}
