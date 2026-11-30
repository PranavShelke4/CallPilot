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
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (message: string, ms = TOAST_DURATION_MS) => {
      setText(message)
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
      bridge().on('overlay:toast', ({ text }) => show(text))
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
      className={`pointer-events-none fixed bottom-3 left-1/2 z-50 -translate-x-1/2 rounded-full border border-white/10 bg-black/70 px-3 py-1 text-[11px] font-medium whitespace-nowrap text-neutral-100 shadow-lg transition-opacity duration-300 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {text}
    </div>
  )
}
