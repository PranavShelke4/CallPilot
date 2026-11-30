/**
 * Teleprompter mode: no chrome, just the current answer in large text, scrolling at a speaking
 * pace (~150 words per minute, adjustable). Hovering pauses it; the controls appear on hover.
 */
import { useEffect, useRef, useState } from 'react'
import { TELEPROMPTER_WPM } from '@shared/tokens'
import { GlassPanel } from '@ui'
import { bridge } from '../lib/bridge'
import { currentIndex, useAnswersStore } from '../stores/answers'
import { useOverlayModes } from '../stores/overlayModes'
import { AnswerMarkdown } from './answer/Markdown'
import { scrollSpeed } from './teleprompterSpeed'

export function Teleprompter() {
  const entries = useAnswersStore((s) => s.entries)
  const index = useAnswersStore(currentIndex)
  const subscribe = useAnswersStore((s) => s.subscribe)
  useEffect(() => subscribe(), [subscribe])
  const entry = entries[index]
  const exit = useOverlayModes((s) => s.setTeleprompter)

  const [wpm, setWpm] = useState<number>(TELEPROMPTER_WPM.default)
  const [hover, setHover] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const position = useRef(0)

  // Speed setting (saved).
  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then((s) => setWpm(s.teleprompterWpm))
      .catch(() => {})
  }, [])
  const changeWpm = (delta: number) => {
    const next = Math.min(
      TELEPROMPTER_WPM.max,
      Math.max(TELEPROMPTER_WPM.min, wpm + delta * TELEPROMPTER_WPM.step)
    )
    setWpm(next)
    void bridge()
      .invoke('settings:update', { teleprompterWpm: next })
      .catch(() => {})
  }

  // Scroll shortcuts (Ctrl+Alt+Up/Down) move the reading position.
  useEffect(
    () =>
      bridge().on('shortcut:action', ({ action }) => {
        const el = scroller.current
        if (!el || (action !== 'scrollAnswerUp' && action !== 'scrollAnswerDown')) return
        const by = Math.round(el.clientHeight * 0.4) * (action === 'scrollAnswerUp' ? -1 : 1)
        position.current = Math.max(0, position.current + by)
        el.scrollTop = position.current
      }),
    []
  )

  // A different answer starts from the top.
  const id = entry?.id
  useEffect(() => {
    position.current = 0
    if (scroller.current) scroller.current.scrollTop = 0
  }, [id])

  // Scroll one animation frame at a time; paused while hovered.
  const text = entry?.text ?? ''
  useEffect(() => {
    if (hover) return
    const words = text.split(/\s+/).filter(Boolean).length
    let last = performance.now()
    let frame = 0
    const step = (now: number) => {
      const el = scroller.current
      if (el) {
        const speed = scrollSpeed(wpm, el.scrollHeight, words)
        position.current = Math.min(
          position.current + (speed * (now - last)) / 1000,
          Math.max(0, el.scrollHeight - el.clientHeight)
        )
        el.scrollTop = position.current
      }
      last = now
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [hover, wpm, text])

  return (
    <GlassPanel
      padded={false}
      className="relative flex h-full flex-col overflow-hidden"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div
        ref={scroller}
        onScroll={(e) => {
          // Manual scrolling (wheel) moves the reading position too.
          if (hover) position.current = e.currentTarget.scrollTop
        }}
        className="overlay-scroll h-full overflow-y-auto px-8 py-6 text-[calc(var(--cp-text-body)*1.8)] leading-snug text-neutral-50"
      >
        {text ? (
          <>
            <AnswerMarkdown
              text={text}
              streaming={entry?.state === 'thinking' || entry?.state === 'streaming'}
            />
            {/* Room to scroll the last line up to the top. */}
            <div className="h-[60%]" aria-hidden />
          </>
        ) : (
          <p className="text-neutral-500">The answer appears here.</p>
        )}
      </div>

      <div
        className={`drag-region absolute inset-x-0 top-0 flex items-center justify-end gap-1 bg-gradient-to-b from-black/60 to-transparent px-3 pt-2 pb-6 transition-opacity ${
          hover ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <span className="mr-auto text-[11px] text-neutral-300">Paused · Teleprompter</span>
        <button
          type="button"
          onClick={() => changeWpm(-1)}
          disabled={wpm <= TELEPROMPTER_WPM.min}
          className="no-drag rounded-md px-2 py-1 text-xs text-neutral-200 hover:bg-white/15 disabled:opacity-40"
          aria-label="Slower"
        >
          −
        </button>
        <span className="w-16 text-center text-[11px] text-neutral-200 tabular-nums">
          {wpm} wpm
        </span>
        <button
          type="button"
          onClick={() => changeWpm(1)}
          disabled={wpm >= TELEPROMPTER_WPM.max}
          className="no-drag rounded-md px-2 py-1 text-xs text-neutral-200 hover:bg-white/15 disabled:opacity-40"
          aria-label="Faster"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => {
            position.current = 0
            if (scroller.current) scroller.current.scrollTop = 0
          }}
          className="no-drag rounded-md px-2 py-1 text-xs text-neutral-200 hover:bg-white/15"
        >
          Restart
        </button>
        <button
          type="button"
          onClick={() => exit(false)}
          className="no-drag rounded-md bg-white/15 px-2.5 py-1 text-xs font-medium text-neutral-50 hover:bg-white/25"
        >
          Exit
        </button>
      </div>
    </GlassPanel>
  )
}
