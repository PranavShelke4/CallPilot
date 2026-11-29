import { useState } from 'react'
import { bridge } from '../lib/bridge'
import { useOverlayInput } from './useOverlayInput'

/**
 * The Ask input: Enter answers the typed question with the conversation as context.
 * Takes keyboard focus only while you type (see useOverlayInput).
 */
export function AskBox() {
  const [value, setValue] = useState('')
  const { props } = useOverlayInput<HTMLInputElement>()

  return (
    <input
      {...props}
      type="text"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        props.onKeyDown(event)
        const question = value.trim()
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && question) {
          event.preventDefault()
          setValue('')
          void bridge().invoke('assist:run', { question: question.slice(0, 2000) })
        }
      }}
      maxLength={2000}
      placeholder="Ask anything…"
      aria-label="Ask CallPilot"
      spellCheck={false}
      className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-white/25 focus:bg-white/10 focus:outline-none"
    />
  )
}
