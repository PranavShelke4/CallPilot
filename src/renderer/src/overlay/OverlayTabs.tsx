import { useEffect, useState } from 'react'
import { bridge } from '../lib/bridge'
import { currentIndex, useAnswersStore } from '../stores/answers'
import { AnswerTab } from './answer/AnswerTab'
import { TranscriptTab } from './TranscriptTab'
import { ContextTab, PinnedStoryChip } from './ContextTab'
import { useContextState, useOverlaySettings } from './useContextState'
import { useOverlayModes } from '../stores/overlayModes'

function TabButton({
  active,
  onClick,
  children
}: {
  active: boolean
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`no-drag rounded-md px-2 py-0.5 text-xs font-medium ${
        active ? 'bg-white/10 text-neutral-100' : 'text-neutral-400 hover:text-neutral-200'
      }`}
    >
      {children}
    </button>
  )
}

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
  const settings = useOverlaySettings()
  const context = useContextState()
  const contextOn = settings?.contextTab ?? false
  const tab = useOverlayModes((s) => s.panelTab)
  const setTab = useOverlayModes((s) => s.setPanelTab)

  useEffect(() => subscribe(), [subscribe])

  // A new answer started (Assist, Ask box, Regenerate): close the drawer (and the Context
  // tab) to show it.
  const [seenStarted, setSeenStarted] = useState(startedCount)
  if (startedCount !== seenStarted) {
    setSeenStarted(startedCount)
    if (drawerOpen) onCloseDrawer()
    if (tab === 'context') setTab('answer')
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
    const showContext = contextOn && tab === 'context'
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {contextOn && (
          <div role="tablist" aria-label="Answer panel" className="-mt-1 flex shrink-0 gap-1">
            <TabButton active={!showContext} onClick={() => setTab('answer')}>
              Answer
            </TabButton>
            <TabButton active={showContext} onClick={() => setTab('context')}>
              Context
            </TabButton>
          </div>
        )}
        {showContext ? (
          <ContextTab mode={settings?.sessionMode ?? 'general'} state={context} />
        ) : (
          <>
            <AnswerTab />
            <PinnedStoryChip state={context} />
          </>
        )}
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
