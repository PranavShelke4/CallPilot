import { useEffect, useRef, useState } from 'react'
import type { SessionMode } from '@shared/answers'
import {
  computeSpeechStats,
  formatSpeechStrip,
  NudgeTracker,
  type Nudge,
  type SpeechStats
} from '@shared/speech'
import { bridge } from '../lib/bridge'
import { useTranscriptStore } from '../stores/transcript'

/** How often the strip recomputes (the transcript store is read, not subscribed to per update). */
const TICK_MS = 1000

function details(stats: SpeechStats): string {
  const lines = [
    `Talking: you ${Math.round(stats.meMs / 1000)} s, them ${Math.round(stats.themMs / 1000)} s`
  ]
  if (stats.wpm !== null) lines.push(`Pace (last 2 min): ${stats.wpm} words per minute`)
  const fillers = Object.entries(stats.fillers)
    .sort((a, b) => b[1] - a[1])
    .map(([w, c]) => `${w} ×${c}`)
  if (fillers.length) lines.push(`Fillers (last 2 min): ${fillers.join(', ')}`)
  lines.push(
    `After questions: ${stats.longPauses} long pause${stats.longPauses === 1 ? '' : 's'} (4 s+), ${stats.quickStarts} quick start${stats.quickStarts === 1 ? '' : 's'}`
  )
  return lines.join('\n')
}

/**
 * Speaking coach (bottom of the panel): "You 62% · 168 wpm · 3 fillers/min" from the Me / Them
 * transcript, with one gentle nudge at a time ("Slow down", "Pause, then answer"). Settings ›
 * AI & Answers › Speaking coach turns it off.
 */
export function SpeechStrip() {
  const subscribe = useTranscriptStore((s) => s.subscribe)
  useEffect(() => subscribe(), [subscribe])

  const [enabled, setEnabled] = useState(true)
  const mode = useRef<SessionMode>('general')
  useEffect(() => {
    const apply = (s: { speakingCoach: boolean; sessionMode: SessionMode }) => {
      setEnabled(s.speakingCoach)
      mode.current = s.sessionMode
    }
    void bridge()
      .invoke('settings:get')
      .then(apply)
      .catch(() => {})
    return bridge().on('settings:changed', apply)
  }, [])

  const tracker = useRef(new NudgeTracker())
  const [view, setView] = useState<{ text: string; title: string; nudge: Nudge | null }>({
    text: '',
    title: '',
    nudge: null
  })

  useEffect(() => {
    if (!enabled) return
    const tick = () => {
      const now = Date.now()
      const stats = computeSpeechStats(useTranscriptStore.getState().segments, now)
      const nudge = tracker.current.update(stats, mode.current, now)
      setView({ text: formatSpeechStrip(stats), title: details(stats), nudge })
    }
    tick()
    const timer = setInterval(tick, TICK_MS)
    const off = bridge().on('session:started', () => tracker.current.reset())
    return () => {
      clearInterval(timer)
      off()
    }
  }, [enabled])

  if (!enabled || (!view.text && !view.nudge)) return null
  return (
    <div
      className="-mb-1 flex h-5 shrink-0 items-center gap-2 overflow-hidden text-[11px] whitespace-nowrap text-neutral-400"
      aria-label="Speaking coach"
    >
      <span className="truncate" title={view.title}>
        {view.text}
      </span>
      {view.nudge && (
        <span
          key={view.nudge.id}
          role="status"
          className="cp-animate ml-auto shrink-0 rounded-pill [animation:cp-toast-in_220ms_ease-out] bg-amber-400/15 px-2 text-amber-200"
        >
          {view.nudge.text}
        </span>
      )}
    </div>
  )
}
