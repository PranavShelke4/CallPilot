import { useState } from 'react'
import { TranscriptTab } from './TranscriptTab'

type Tab = 'assist' | 'transcript'
const TAB_KEY = 'callpilot.overlayTab'

function loadTab(): Tab {
  try {
    return localStorage.getItem(TAB_KEY) === 'assist' ? 'assist' : 'transcript'
  } catch {
    return 'transcript'
  }
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'assist', label: 'Assist' },
  { id: 'transcript', label: 'Transcript' }
]

/** The overlay's content area: Assist (answers) and Transcript. */
export function OverlayTabs() {
  const [tab, setTab] = useState<Tab>(loadTab)

  const select = (next: Tab) => {
    setTab(next)
    try {
      localStorage.setItem(TAB_KEY, next)
    } catch {
      // Storage unavailable: the tab just isn't remembered.
    }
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
      {tab === 'transcript' ? (
        <TranscriptTab />
      ) : (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-neutral-500">
          Answers will appear here. Type a question below.
        </div>
      )}
    </div>
  )
}
