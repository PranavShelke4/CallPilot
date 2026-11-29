import {
  useCallback,
  useEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent
} from 'react'
import { bridge } from '../lib/bridge'
import { useOverlayStore } from '../stores/overlay'

const INPUT_ATTR = 'data-overlay-input'

/**
 * Text inputs in the overlay. The overlay is non-focusable so it never steals focus from
 * the meeting app: clicking an input asks main to make it focusable first. Focus is handed
 * back to the previous app on Escape or when it leaves the overlay's inputs (moving
 * between the Ask box and the search box keeps it).
 */
export function useOverlayInput<T extends HTMLInputElement>(onEscape?: () => void) {
  const ref = useRef<T>(null)
  const focused = useOverlayStore((s) => s.focused)

  // Main ended the focus session (overlay hidden, user clicked another app): drop DOM focus.
  useEffect(() => {
    if (!focused) ref.current?.blur()
  }, [focused])

  /** Focus this input, asking main for window focus first if needed. */
  const focusInput = useCallback(() => {
    if (useOverlayStore.getState().focused) {
      ref.current?.focus()
      return
    }
    void bridge()
      .invoke('overlay:requestFocus')
      .then(({ focused: ok }) => {
        if (ok) ref.current?.focus()
      })
  }, [])

  const props = {
    ref,
    [INPUT_ATTR]: '',
    onMouseDown: (event: MouseEvent<T>) => {
      if (useOverlayStore.getState().focused) return
      event.preventDefault() // can't take focus yet; ask main first
      focusInput()
    },
    onKeyDown: (event: KeyboardEvent<T>) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onEscape?.()
        ref.current?.blur() // onBlur releases focus
      }
    },
    onBlur: (event: FocusEvent<T>) => {
      const next = event.relatedTarget as HTMLElement | null
      if (next?.closest(`[${INPUT_ATTR}]`)) return // still typing in the overlay
      void bridge().invoke('overlay:releaseFocus', { restore: true })
    }
  }

  return { ref, props, focusInput }
}
