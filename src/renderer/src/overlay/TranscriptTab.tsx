import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { TranscriptionStatus, TranscriptSegment } from '@shared/transcript'
import { useTranscriptStore } from '../stores/transcript'
import {
  COMPACT_LINES,
  compactWindow,
  findMatches,
  splitMatches,
  stepMatch
} from './transcriptSearch'
import { confirmedWords } from './liveTurn'
import { useOverlayInput } from './useOverlayInput'

/** Lines rendered in full mode (the complete transcript stays in main). */
const MAX_RENDERED = 300
const COMPACT_KEY = 'callpilot.transcriptCompact'

/** Them's turns in full white, Me's in grey (label and text). */
const SPEAKER = {
  them: { label: 'Them', className: 'text-blue-400', textClassName: 'text-neutral-100' },
  me: { label: 'Me', className: 'text-neutral-400', textClassName: 'text-neutral-400' }
} as const

function emptyHint(status: TranscriptionStatus): string {
  if (status.state === 'off' && status.reason === 'no-key') {
    return `Add a ${status.provider} API key in Settings > API keys to see the live transcript.`
  }
  if (status.state === 'off') return 'Press Ctrl+Shift+L to start listening.'
  if (status.state === 'error') return status.message
  return 'Listening… the transcript appears here.'
}

function loadCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) === '1'
  } catch {
    return false
  }
}

function Line({
  segment,
  query,
  current
}: {
  segment: TranscriptSegment
  query: string
  current: boolean
}) {
  const speaker = SPEAKER[segment.speaker]
  // A turn still in progress: the provider's confirmed words, then the interim tail in italics.
  const all = segment.text.split(/\s+/).filter(Boolean)
  const confirmed = confirmedWords(segment)
  const solid = all.slice(0, confirmed).join(' ')
  const tail = all.slice(confirmed).join(' ')
  const highlighted = (text: string) =>
    splitMatches(text, query).map((part, i) =>
      part.match ? (
        <mark key={i} className="rounded-sm bg-yellow-400/70 px-px text-black not-italic">
          {part.text}
        </mark>
      ) : (
        <span key={i}>{part.text}</span>
      )
    )
  return (
    <p
      data-segment={segment.id}
      data-speaker={segment.speaker}
      className={`rounded px-1 ${current ? 'bg-yellow-400/15' : ''} ${speaker.textClassName}`}
    >
      <span className={`mr-1.5 text-[11px] font-semibold ${speaker.className}`}>
        {speaker.label}
      </span>
      {solid && <span>{highlighted(solid)}</span>}
      {solid && tail && ' '}
      {tail && <span className="italic opacity-70">{highlighted(tail)}</span>}
    </p>
  )
}

export function TranscriptTab() {
  const segments = useTranscriptStore((s) => s.segments)
  const status = useTranscriptStore((s) => s.status)
  const subscribe = useTranscriptStore((s) => s.subscribe)

  const [compact, setCompact] = useState(loadCompact)
  const [query, setQuery] = useState('')
  const [matchIndex, setMatchIndex] = useState(-1)
  const [pinned, setPinned] = useState(true) // following live text
  const scroller = useRef<HTMLDivElement>(null)

  const search = useOverlayInput<HTMLInputElement>(() => {
    setQuery('')
    setMatchIndex(-1)
  })

  useEffect(() => subscribe(), [subscribe])

  // Ctrl+F (while the overlay has focus) jumps to the search box.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setCompact(false)
        search.focusInput()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [search])

  const toggleCompact = () => {
    setCompact((value) => {
      try {
        localStorage.setItem(COMPACT_KEY, value ? '0' : '1')
      } catch {
        // Storage unavailable: the choice just isn't remembered.
      }
      return !value
    })
    setPinned(true)
  }

  const searching = query.trim().length > 0
  const matches = useMemo(() => findMatches(segments, query), [segments, query])
  const currentMatch = matchIndex >= 0 ? matches[matchIndex] : undefined
  const visible = compact && !searching ? compactWindow(segments) : segments.slice(-MAX_RENDERED)

  /** New query: start at the most recent match. */
  const changeQuery = (next: string) => {
    setQuery(next)
    setMatchIndex(findMatches(segments, next).length - 1)
  }

  // Follow live text unless the user scrolled up or is searching.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned && !searching) el.scrollTop = el.scrollHeight
  }, [segments, pinned, searching, compact])

  // Bring the current match into view.
  useEffect(() => {
    if (!currentMatch) return
    scroller.current
      ?.querySelector(`[data-segment="${currentMatch}"]`)
      ?.scrollIntoView({ block: 'center' })
  }, [currentMatch])

  const onScroll = () => {
    const el = scroller.current
    if (!el || searching) return
    setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
  }

  const jumpToLive = () => {
    setQuery('')
    setMatchIndex(-1)
    setPinned(true)
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      setMatchIndex((i) => stepMatch(i, matches.length, event.shiftKey ? -1 : 1))
      return
    }
    search.props.onKeyDown(event)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <input
            {...search.props}
            onKeyDown={onSearchKey}
            type="text"
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            placeholder="Search transcript (Ctrl+F)"
            aria-label="Search transcript"
            spellCheck={false}
            className="w-full rounded-md border border-white/10 bg-white/5 py-1 pr-16 pl-2 text-xs text-neutral-100 placeholder:text-neutral-500 focus:border-white/25 focus:outline-none"
          />
          {searching && (
            <span className="absolute top-1/2 right-2 -translate-y-1/2 text-[10px] text-neutral-400">
              {matches.length ? `${matchIndex + 1} of ${matches.length}` : 'no matches'}
            </span>
          )}
        </div>
        {searching && matches.length > 1 && (
          <>
            <button
              type="button"
              aria-label="Previous match"
              onClick={() => setMatchIndex((i) => stepMatch(i, matches.length, -1))}
              className="no-drag rounded px-1.5 text-xs text-neutral-400 hover:bg-white/10 hover:text-neutral-100"
            >
              ↑
            </button>
            <button
              type="button"
              aria-label="Next match"
              onClick={() => setMatchIndex((i) => stepMatch(i, matches.length, 1))}
              className="no-drag rounded px-1.5 text-xs text-neutral-400 hover:bg-white/10 hover:text-neutral-100"
            >
              ↓
            </button>
          </>
        )}
        <button
          type="button"
          aria-pressed={compact}
          onClick={toggleCompact}
          title={compact ? 'Show the full transcript' : `Show only the last ${COMPACT_LINES} lines`}
          className={`no-drag rounded-md px-2 py-1 text-[11px] ${
            compact
              ? 'bg-white/15 text-neutral-100'
              : 'text-neutral-400 hover:bg-white/10 hover:text-neutral-100'
          }`}
        >
          Compact
        </button>
      </div>

      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          onScroll={onScroll}
          className={`overlay-scroll h-full space-y-1 pr-1 text-body leading-snug ${compact && !searching ? 'overflow-hidden' : 'overflow-y-auto'}`}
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
              <Line
                key={segment.id}
                segment={segment}
                query={query}
                current={segment.id === currentMatch}
              />
            ))
          )}
        </div>

        {!pinned && !searching && visible.length > 0 && (
          <button
            type="button"
            onClick={jumpToLive}
            className="no-drag absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-blue-500/90 px-3 py-1 text-[11px] font-medium text-white shadow-lg hover:bg-blue-500"
          >
            Jump to live ↓
          </button>
        )}

        {(status.state === 'reconnecting' || (status.state === 'error' && visible.length > 0)) && (
          <span
            className={`absolute top-0 right-1 rounded-full px-2 py-0.5 text-[10px] ${
              status.state === 'error' ? 'bg-red-500/80 text-white' : 'bg-amber-500/80 text-black'
            }`}
            title={
              status.state === 'error'
                ? status.message
                : 'Reconnecting to the transcription service'
            }
          >
            {status.state === 'error' ? 'Transcription stopped' : 'Reconnecting…'}
          </span>
        )}
      </div>
    </div>
  )
}
