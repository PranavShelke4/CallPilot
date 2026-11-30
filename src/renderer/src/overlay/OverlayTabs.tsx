import { useEffect, useState } from 'react'
import { bridge } from '../lib/bridge'
import { currentIndex, useAnswersStore } from '../stores/answers'
import { AnswerTab } from './answer/AnswerTab'
import { TranscriptTab } from './TranscriptTab'

/**
 * The overlay's main area: the answer, or the full transcript drawer (Them/Me labelled,
 * searchable) when it's open from row 2's ⛶ button.
 */
export function OverlayTabs({
  drawerOpen,
  onCloseDrawer
}: {
  drawerOpen: boolean
  onCloseDrawer: () => void
}) {
  const subscribe = useAnswersStore((s) => s.subscribe)
  const startedCount = useAnswersStore((s) => s.startedCount)

  useEffect(() => subscribe(), [subscribe])

  // A new answer started (Assist, Ask box, Regenerate): close the drawer to show it.
  const [seenStarted, setSeenStarted] = useState(startedCount)
  if (startedCount !== seenStarted) {
    setSeenStarted(startedCount)
    if (drawerOpen) onCloseDrawer()
  }

  // Copy-answer shortcut (Ctrl+Shift+C): copies the answer, even with the drawer open.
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

  if (!drawerOpen) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <AnswerTab />
      </div>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" role="region" aria-label="Full transcript">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-neutral-300">Full transcript</span>
        <button
          type="button"
          onClick={onCloseDrawer}
          className="no-drag rounded-md px-2 py-0.5 text-xs text-neutral-400 hover:bg-white/10 hover:text-neutral-100"
        >
          Back to answer
        </button>
      </div>
      <TranscriptTab />
    </div>
  )
}
