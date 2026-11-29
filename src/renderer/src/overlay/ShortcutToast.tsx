import { useEffect, useState } from 'react'
import { TOAST_DURATION_MS } from '@shared/constants'
import { SHORTCUT_LABELS } from '@shared/shortcuts'
import { bridge } from '../lib/bridge'

/** Brief confirmation when a global shortcut fires or main sends a toast. Stays 1.2s, then fades. */
export function ShortcutToast() {
  const [text, setText] = useState('')
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (message: string) => {
      setText(message)
      setVisible(true)
      clearTimeout(timer)
      timer = setTimeout(() => setVisible(false), TOAST_DURATION_MS)
    }
    const offs = [
      bridge().on('shortcut:action', ({ action, detail }) =>
        show(detail ? `${SHORTCUT_LABELS[action]} · ${detail}` : SHORTCUT_LABELS[action])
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
      className={`pointer-events-none absolute bottom-16 left-1/2 -translate-x-1/2 rounded-full border border-white/10 bg-black/70 px-3 py-1 text-[11px] font-medium whitespace-nowrap text-neutral-100 shadow-lg transition-opacity duration-300 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {text}
    </div>
  )
}
