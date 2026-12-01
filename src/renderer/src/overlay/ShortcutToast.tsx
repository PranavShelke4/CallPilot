import { useEffect, useState } from 'react'
import { TOAST_DURATION_MS } from '@shared/constants'
import { SHORTCUT_LABELS } from '@shared/shortcuts'
import { bridge } from '../lib/bridge'

/**
 * Brief confirmation when a global shortcut fires (1 s) or main sends a toast (a little longer,
 * it usually says more). Fixed to the window, so it shows even when the overlay is collapsed.
 */
const SHORTCUT_TOAST_MS = 1000

export function ShortcutToast() {
  const [text, setText] = useState('')
  const [warning, setWarning] = useState(false)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (message: string, ms = TOAST_DURATION_MS, tone?: 'info' | 'warning') => {
      setText(message)
      setWarning(tone === 'warning')
      setVisible(true)
      clearTimeout(timer)
      timer = setTimeout(() => setVisible(false), ms)
    }
    const offs = [
      bridge().on('shortcut:action', ({ action, detail }) =>
        show(
          detail ? `${SHORTCUT_LABELS[action]} · ${detail}` : SHORTCUT_LABELS[action],
          SHORTCUT_TOAST_MS
        )
      ),
      // Warnings (e.g. a speech-to-text failover) stay up a little longer.
      bridge().on('overlay:toast', ({ text, tone }) =>
        show(text, tone === 'warning' ? TOAST_DURATION_MS * 2 : TOAST_DURATION_MS, tone)
      )
    ]
    return () => {
      offs.forEach((off) => off())
      clearTimeout(timer)
    }
  }, [])

  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed bottom-3 left-1/2 z-50 -translate-x-1/2 rounded-full border px-3 py-1 text-[11px] font-medium whitespace-nowrap shadow-lg transition-opacity duration-300 ${
        warning
          ? 'border-amber-400/40 bg-amber-950/85 text-amber-100'
          : 'border-white/10 bg-black/70 text-neutral-100'
      } ${visible ? 'opacity-100' : 'opacity-0'}`}
    >
      {text}
    </div>
  )
}
