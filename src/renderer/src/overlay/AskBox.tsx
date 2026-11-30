import { useEffect, useState } from 'react'
import { ATTACHMENT_DEFAULT_QUESTION } from '@shared/attachments'
import { bridge } from '../lib/bridge'
import { useAnswersStore } from '../stores/answers'
import { useOverlayInput } from './useOverlayInput'

/** Dispatched on window to focus the Ask box (the "Ask…" quick action button). */
export const FOCUS_ASK_EVENT = 'callpilot:focus-ask'

/**
 * The Ask input: Enter answers the typed question with the conversation as context.
 * Takes keyboard focus only while you type (see useOverlayInput).
 */
export function AskBox() {
  const [value, setValue] = useState('')
  const { props, focusInput } = useOverlayInput<HTMLInputElement>()
  const hasAttachments = useAnswersStore((s) => s.pending.length > 0)

  // "Ask…" quick action: its button (DOM event) or its global shortcut (from main).
  useEffect(() => {
    window.addEventListener(FOCUS_ASK_EVENT, focusInput)
    const off = bridge().on('overlay:focusAsk', focusInput)
    return () => {
      window.removeEventListener(FOCUS_ASK_EVENT, focusInput)
      off()
    }
  }, [focusInput])

  return (
    <input
      {...props}
      type="text"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        props.onKeyDown(event)
        // With files attached, Enter alone asks about them.
        const question = value.trim() || (hasAttachments ? ATTACHMENT_DEFAULT_QUESTION : '')
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && question) {
          event.preventDefault()
          setValue('')
          void bridge().invoke('assist:run', { question: question.slice(0, 2000) })
        }
      }}
      maxLength={2000}
      placeholder={
        hasAttachments
          ? 'Ask about the attached files… (Enter to send)'
          : 'Ask about the conversation…'
      }
      aria-label="Ask CallPilot"
      spellCheck={false}
      className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-white/25 focus:bg-white/10 focus:outline-none"
    />
  )
}
