import { useEffect, useRef, useState } from 'react'
import { bridge } from '../../lib/bridge'

/** Copies `text` via main (renderers have no clipboard permission) and confirms briefly. */
export function CopyButton({
  text,
  label = 'Copy',
  className = ''
}: {
  text: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = () => {
    void bridge()
      .invoke('clipboard:writeText', { text })
      .then(() => {
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1500)
      })
  }

  return (
    <button
      type="button"
      onClick={copy}
      disabled={!text}
      className={`no-drag rounded px-1.5 py-0.5 text-[11px] text-neutral-400 hover:bg-white/10 hover:text-neutral-100 disabled:opacity-40 ${className}`}
    >
      {copied ? 'Copied' : label}
    </button>
  )
}
