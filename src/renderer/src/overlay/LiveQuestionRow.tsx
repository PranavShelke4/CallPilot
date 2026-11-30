/**
 * Overlay row 2 (SPEC B3): Them's level, the live question as word chips, Clear, and the
 * transcript drawer toggle.
 *
 *   [▮▮▮]  [How would you] [design a rate] [limiter …]          [Clear Ctrl ⇧ ⌫] [⛶]
 *
 * The chips are the current turn: final words solid, words still being recognised in italics
 * at 70% opacity. One line, newest on the right (older chips scroll off to the left). When the
 * turn ends (question detected, Me answers, or 2.5 s of silence) the chips flash once.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import type { ShortcutsState } from '@shared/shortcuts'
import { cx, GlassPanel, IconButton, LevelMeter, PillButton } from '@ui'
import { bridge } from '../lib/bridge'
import { useTranscriptStore } from '../stores/transcript'
import {
  chipsFor,
  initialTurn,
  turnReducer,
  TURN_END_SILENCE_MS,
  words as splitWords
} from './liveTurn'

const wordCount = (text: string) => splitWords(text).length

const PLATFORM: 'darwin' | 'win32' = navigator.userAgent.includes('Mac') ? 'darwin' : 'win32'

/** Them's speech level, 0..1 (silent below about -45 dBFS). */
function useThemLevel(): { level: number; speaking: boolean } {
  const [rms, setRms] = useState(0)
  useEffect(
    () =>
      bridge()
        .stream('level')
        .onMessage((l) => {
          if (l.source === 'system') setRms(l.rms)
        }),
    []
  )
  const db = rms > 0 ? 20 * Math.log10(rms) : -100
  const level = Math.max(0, Math.min(1, (db + 50) / 40))
  return { level, speaking: db > -45 }
}

function useClearShortcut(): string | null {
  const [state, setState] = useState<ShortcutsState | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('shortcuts:get')
      .then(setState)
      .catch(() => {})
    return bridge().on('shortcuts:changed', setState)
  }, [])
  const s = state?.status.clearLive
  if (s && (s.state === 'registered' || s.state === 'fallback')) return s.accelerator
  return state?.bindings.clearLive ?? null
}

const ExpandIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    aria-hidden
  >
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </svg>
)

export function LiveQuestionRow({
  drawerOpen,
  onToggleDrawer,
  className
}: {
  drawerOpen: boolean
  onToggleDrawer: () => void
  className?: string
}) {
  const segments = useTranscriptStore((s) => s.segments)
  const subscribe = useTranscriptStore((s) => s.subscribe)
  useEffect(() => subscribe(), [subscribe])

  const [turn, dispatch] = useReducer(turnReducer, initialTurn)
  const { level, speaking } = useThemLevel()
  const clearShortcut = useClearShortcut()

  // Follow the transcript: every new or changed segment goes through the turn reducer.
  const seen = useRef(new Map<string, string>())
  useEffect(() => {
    if (segments.length === 0) {
      seen.current.clear()
      dispatch({ type: 'reset' })
      return
    }
    for (const s of segments) {
      const key = `${s.text}|${s.isFinal}`
      if (seen.current.get(s.id) === key) continue
      seen.current.set(s.id, key)
      dispatch({ type: 'segment', segment: s })
    }
  }, [segments])

  // A question was detected: the turn is captured.
  useEffect(() => bridge().on('assist:questionDetected', () => dispatch({ type: 'end' })), [])
  // Clear (button or Ctrl+Shift+Backspace) hides every word Them has said so far; only words
  // after this point show.
  const clear = useCallback(() => {
    const counts: Record<string, number> = {}
    for (const seg of useTranscriptStore.getState().segments) {
      if (seg.speaker === 'them') counts[seg.id] = wordCount(seg.text)
    }
    dispatch({ type: 'clear', words: counts })
  }, [])
  useEffect(
    () =>
      bridge().on('shortcut:action', ({ action }) => {
        if (action === 'clearLive') clear()
      }),
    [clear]
  )

  const turnSegments = useMemo(() => {
    const byId = new Map(segments.map((s) => [s.id, s]))
    return turn.ids.map((id) => byId.get(id)).filter((s) => s !== undefined)
  }, [segments, turn.ids])
  const chips = useMemo(() => chipsFor(turnSegments, turn.skip), [turnSegments, turn.skip])

  // Silence ends the turn: nothing new from Them for a while after their last final words.
  const lastChange = turnSegments.map((s) => `${s.id}:${s.text}:${s.isFinal}`).join('|')
  useEffect(() => {
    if (turn.ended || turnSegments.length === 0) return
    const timer = setTimeout(() => dispatch({ type: 'end' }), TURN_END_SILENCE_MS)
    return () => clearTimeout(timer)
  }, [lastChange, turn.ended, turnSegments.length])

  // Keep the newest words in view.
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = strip.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [chips])

  // Flash once when a turn is captured.
  const [flashing, setFlashing] = useState(false)
  const lastFlash = useRef(turn.flash)
  useEffect(() => {
    if (turn.flash === lastFlash.current) return
    lastFlash.current = turn.flash
    setFlashing(true)
    const t = setTimeout(() => setFlashing(false), 700)
    return () => clearTimeout(t)
  }, [turn.flash])

  return (
    <GlassPanel padded={false} className={cx('h-14 shrink-0', className)}>
      <div className="flex h-full items-center gap-2 px-2">
        <span
          className="no-drag grid h-10 w-10 shrink-0 place-items-center"
          title={speaking ? 'They are speaking' : 'Silent'}
        >
          <LevelMeter
            bars={3}
            level={speaking ? Math.max(level, 0.34) : 0}
            active={speaking}
            label="Them"
          />
        </span>

        <div
          ref={strip}
          data-live-strip=""
          aria-live="polite"
          aria-label="What they're saying"
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,transparent,black_32px)]"
        >
          {chips.length === 0 ? (
            <span className="pl-8 text-label text-subtle">
              {turn.ids.length === 0 ? 'Their question shows here as they speak.' : ''}
            </span>
          ) : (
            <>
              <span className="w-6 shrink-0" />
              {chips.map((chip, i) => (
                <span
                  key={i}
                  className={cx(
                    'inline-flex h-8 shrink-0 items-center rounded-pill border px-2.5 text-body transition-colors duration-300',
                    chip.partial
                      ? 'border-transparent bg-glass-strong italic opacity-70'
                      : 'border-glass-border bg-glass-strong text-fg',
                    flashing && 'flash-on border-accent bg-accent/30 text-fg opacity-100'
                  )}
                >
                  {chip.text}
                </span>
              ))}
            </>
          )}
        </div>

        <PillButton
          size="lg"
          label="Clear"
          {...(clearShortcut ? { shortcut: clearShortcut, platform: PLATFORM } : {})}
          title="Clear the live transcript"
          onClick={clear}
          className="no-drag shrink-0"
        />
        <IconButton
          size="lg"
          icon={<ExpandIcon />}
          label={drawerOpen ? 'Close the full transcript' : 'Open the full transcript'}
          active={drawerOpen}
          onClick={onToggleDrawer}
          className="no-drag shrink-0"
        />
      </div>
    </GlassPanel>
  )
}
