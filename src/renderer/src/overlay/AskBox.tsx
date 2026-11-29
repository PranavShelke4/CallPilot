import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { bridge } from '../lib/bridge'
import { useOverlayStore } from '../stores/overlay'

/**
 * The overlay is non-focusable so it never steals focus from the meeting app.
 * Clicking this box asks main to make it focusable for as long as the user types;
 * Escape or leaving the box hands focus back to the previous app.
 */
export function AskBox() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  const focused = useOverlayStore((s) => s.focused)

  // Main ended the focus session (overlay hidden, user clicked another app): drop DOM focus.
  useEffect(() => {
    if (!focused) inputRef.current?.blur()
  }, [focused])

  const onMouseDown = (event: MouseEvent<HTMLInputElement>) => {
    if (focused) return
    // The window can't take focus yet; ask main first, then focus the input.
    event.preventDefault()
    void bridge()
      .invoke('overlay:requestFocus')
      .then(({ focused: ok }) => {
        if (ok) inputRef.current?.focus()
      })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      inputRef.current?.blur() // onBlur releases focus
    }
  }

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onMouseDown={onMouseDown}
      onKeyDown={onKeyDown}
      onBlur={() => void bridge().invoke('overlay:releaseFocus', { restore: true })}
      placeholder="Ask anything…"
      aria-label="Ask CallPilot"
      spellCheck={false}
      className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-white/25 focus:bg-white/10 focus:outline-none"
    />
  )
}
