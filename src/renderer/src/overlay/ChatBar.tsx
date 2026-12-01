import { useEffect, useState } from 'react'
import { cx, GlassPanel } from '@ui'
import { ATTACHMENT_DEFAULT_QUESTION } from '@shared/attachments'
import { bridge } from '../lib/bridge'
import { currentIndex, useAnswersStore } from '../stores/answers'
import { attachFiles } from './attachFiles'
import { AttachmentTray } from './Attachments'
import { useOverlayInput } from './useOverlayInput'

export const MAX_CHAT_CHARS = 4000

/**
 * Chat, under Row 2 (Ctrl+Shift+Space or the Chat button): type anything ("make that answer
 * simpler", "what's their tech stack?", "give me a question to ask them"). The window takes
 * keyboard focus while it's open. Enter sends (with the answer on screen and any attached
 * files); Esc closes and gives focus back to the app you were in. Paste an image, or drop
 * images, PDFs (≤20 MB, first 10 pages) and code/text files on the overlay to attach them.
 */
export function ChatBar({
  focusKey,
  onClose,
  className
}: {
  /** Changes each time the chat is opened again: the input takes focus. */
  focusKey: number
  onClose: () => void
  className?: string
}) {
  const [value, setValue] = useState('')
  const { ref, props, focusInput } = useOverlayInput<HTMLInputElement>(onClose)
  const hasAttachments = useAnswersStore((s) => s.pending.length > 0)

  useEffect(() => {
    focusInput()
  }, [focusKey, focusInput])

  const send = () => {
    // With files attached, Enter alone asks about them.
    const message = value.trim() || (hasAttachments ? ATTACHMENT_DEFAULT_QUESTION : '')
    if (!message) return
    const state = useAnswersStore.getState()
    const onScreenId = state.entries[currentIndex(state)]?.id
    void bridge()
      .invoke('assist:chat', {
        message: message.slice(0, MAX_CHAT_CHARS),
        ...(onScreenId ? { onScreenId } : {})
      })
      .catch(() => {})
    setValue('')
    // Done: the answer streams below and focus goes back to the meeting app.
    ref.current?.blur()
    onClose()
  }

  return (
    <GlassPanel
      padded={false}
      className={cx('flex shrink-0 flex-col gap-1.5 px-3 py-2', className)}
    >
      <AttachmentTray />
      <input
        {...props}
        type="text"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          props.onKeyDown(event)
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            send()
          }
        }}
        onPaste={(event) => {
          // A pasted image (or copied files) is attached; pasted text goes in the input.
          const files = [...event.clipboardData.files]
          if (files.length === 0) return
          event.preventDefault()
          void attachFiles(
            files.map((f) =>
              f.name && f.name !== 'image.png'
                ? f
                : new File([f], `pasted-${Date.now()}.${f.type.split('/')[1] || 'png'}`, {
                    type: f.type
                  })
            )
          )
        }}
        maxLength={MAX_CHAT_CHARS}
        placeholder={
          hasAttachments
            ? 'Ask about the attached files… (Enter to send)'
            : 'Ask anything: “make that answer simpler”, “what’s their tech stack?”…'
        }
        aria-label="Chat with CallPilot"
        spellCheck={false}
        className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-white/25 focus:bg-white/10 focus:outline-none"
      />
      <p className="text-[11px] text-neutral-500">
        Enter sends · Esc closes · paste an image or drop files (PDF ≤20 MB, first 10 pages)
      </p>
    </GlassPanel>
  )
}
