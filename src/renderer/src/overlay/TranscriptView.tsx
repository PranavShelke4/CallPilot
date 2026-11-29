import { useEffect, useLayoutEffect, useRef } from 'react'
import type { TranscriptionStatus } from '@shared/transcript'
import { useTranscriptStore } from '../stores/transcript'

/** How many recent segments the overlay renders (the full transcript stays in main). */
const VISIBLE = 80

const SPEAKER = {
  them: { label: 'Them', className: 'text-emerald-300' },
  me: { label: 'Me', className: 'text-sky-300' }
} as const

function emptyHint(status: TranscriptionStatus): string {
  if (status.state === 'off' && status.reason === 'no-key') {
    return 'Add a Deepgram API key in Settings > API keys to see the live transcript.'
  }
  if (status.state === 'off') return 'Press Ctrl+Shift+L to start listening.'
  if (status.state === 'error') return status.message
  return 'Listening… the transcript appears here.'
}

export function TranscriptView() {
  const segments = useTranscriptStore((s) => s.segments)
  const status = useTranscriptStore((s) => s.status)
  const subscribe = useTranscriptStore((s) => s.subscribe)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true) // follow new text unless the user scrolled up

  useEffect(() => subscribe(), [subscribe])

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [segments])

  const visible = segments.slice(-VISIBLE)

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
        className="h-full space-y-1.5 overflow-y-auto pr-1 text-[13px] leading-snug"
        aria-live="polite"
        aria-label="Live transcript"
      >
        {visible.length === 0 ? (
          <p
            className={`flex h-full items-center justify-center px-6 text-center text-xs ${
              status.state === 'error' ? 'text-red-300' : 'text-neutral-500'
            }`}
          >
            {emptyHint(status)}
          </p>
        ) : (
          visible.map((segment) => (
            <p
              key={segment.id}
              className={segment.isFinal ? 'text-neutral-100' : 'text-neutral-400'}
            >
              <span
                className={`mr-1.5 text-[11px] font-semibold ${SPEAKER[segment.speaker].className}`}
              >
                {SPEAKER[segment.speaker].label}
              </span>
              {segment.text}
            </p>
          ))
        )}
      </div>
      {(status.state === 'reconnecting' || (status.state === 'error' && visible.length > 0)) && (
        <span
          className={`absolute top-0 right-1 rounded-full px-2 py-0.5 text-[10px] ${
            status.state === 'error' ? 'bg-red-500/80 text-white' : 'bg-amber-500/80 text-black'
          }`}
          title={
            status.state === 'error' ? status.message : 'Reconnecting to the transcription service'
          }
        >
          {status.state === 'error' ? 'Transcription stopped' : 'Reconnecting…'}
        </span>
      )}
    </div>
  )
}
