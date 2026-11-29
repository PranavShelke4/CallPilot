import { useEffect, useState } from 'react'
import { bridge } from '../lib/bridge'
import { currentIndex, useAnswersStore } from '../stores/answers'
import { AnswerTab } from './answer/AnswerTab'
import { TranscriptTab } from './TranscriptTab'

type Tab = 'answer' | 'transcript'
const TAB_KEY = 'callpilot.overlayTab'

function loadTab(): Tab {
  try {
    return localStorage.getItem(TAB_KEY) === 'transcript' ? 'transcript' : 'answer'
  } catch {
    return 'answer'
  }
}

function saveTab(tab: Tab): void {
  try {
    localStorage.setItem(TAB_KEY, tab)
  } catch {
    // Storage unavailable: the tab just isn't remembered.
  }
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'answer', label: 'Answer' },
  { id: 'transcript', label: 'Transcript' }
]

/** The overlay's content area: Answer (main) and Transcript. */
export function OverlayTabs() {
  const [tab, setTab] = useState<Tab>(loadTab)
  const subscribe = useAnswersStore((s) => s.subscribe)
  const startedCount = useAnswersStore((s) => s.startedCount)

  useEffect(() => subscribe(), [subscribe])

  // A new answer started (Assist, Ask box, Regenerate): show it.
  const [seenStarted, setSeenStarted] = useState(startedCount)
  if (startedCount !== seenStarted) {
    setSeenStarted(startedCount)
    setTab('answer')
  }

  // Copy-answer shortcut (Ctrl+Shift+C): copies the answer on screen, from either tab.
  useEffect(
    () =>
      bridge().on('shortcut:action', ({ action }) => {
        if (action !== 'copyAnswer') return
        const state = useAnswersStore.getState()
        const text = state.entries[currentIndex(state)]?.text
        if (text) void bridge().invoke('clipboard:writeText', { text })
      }),
    []
  )

  const select = (next: Tab) => {
    setTab(next)
    saveTab(next)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex gap-1" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => select(t.id)}
            className={`no-drag rounded-md px-2.5 py-1 text-xs ${
              tab === t.id
                ? 'bg-white/15 font-medium text-neutral-100'
                : 'text-neutral-400 hover:bg-white/5 hover:text-neutral-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'transcript' ? <TranscriptTab /> : <AnswerTab />}
    </div>
  )
}
