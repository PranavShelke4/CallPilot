import { useEffect, useState } from 'react'
import { cx, GlassPanel } from '@ui'
import { bridge } from '../lib/bridge'
import { useSettingsAppearance } from '../lib/useSettingsAppearance'
import { useOverlayStore } from '../stores/overlay'
import { ChatBar } from './ChatBar'
import { FOCUS_ASK_EVENT } from './chatEvents'
import { CloudTimeBanner } from './CloudTimeBanner'
import { EchoBanner } from './EchoBanner'
import { AttachmentTray, DropZone } from './Attachments'
import { ShortcutToast } from './ShortcutToast'
import { StealthMarker } from './StealthMarker'
import { StealthWarning } from './StealthWarning'
import { SessionEndedBanner } from './SessionEndedBanner'
import { TopBar } from './TopBar'
import { Teleprompter } from './Teleprompter'
import { useOverlayModes } from '../stores/overlayModes'
import { OverlayTabs } from './OverlayTabs'
import { LiveQuestionRow } from './LiveQuestionRow'
import { QuickActionBar } from './QuickActionBar'
import { TermChips } from './TermChips'
import { SpeechStrip } from './SpeechStrip'

export function OverlayApp() {
  const clickThrough = useOverlayStore((s) => s.clickThrough)
  const subscribe = useOverlayStore((s) => s.subscribe)

  useEffect(() => subscribe(), [subscribe])
  // Theme and the overlay font size setting (answers and transcript text).
  useSettingsAppearance()

  const [collapsed, setCollapsed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const teleprompter = useOverlayModes((s) => s.teleprompter)
  // Collapse: the window shrinks (200 ms) and then the rows go; expand: the rows come back
  // and the window grows to its previous size.
  const toggleCollapsed = () => {
    const next = !collapsed
    if (!next) setCollapsed(false)
    void bridge()
      .invoke('overlay:setCollapsed', { collapsed: next })
      .then(setCollapsed)
      .catch(() => setCollapsed(false))
  }
  const edge = clickThrough ? 'border-dashed !border-sky-300/50' : ''

  // Chat (under Row 2): opened by the Chat button, "Ask…", a dropped file or Ctrl+Shift+Space
  // (from main). Opening it expands a collapsed overlay; each open focuses the input again.
  const [chat, setChat] = useState({ open: false, focusKey: 0 })
  useEffect(() => {
    const open = () => {
      if (collapsed) toggleCollapsed()
      setChat((c) => ({ open: true, focusKey: c.focusKey + 1 }))
    }
    window.addEventListener(FOCUS_ASK_EVENT, open)
    const off = bridge().on('overlay:focusAsk', open)
    return () => {
      window.removeEventListener(FOCUS_ASK_EVENT, open)
      off()
    }
  })

  if (teleprompter) {
    return (
      <div className="h-full p-px text-neutral-100">
        <Teleprompter />
        <ShortcutToast />
        <StealthMarker />
      </div>
    )
  }

  return (
    // Transparent window body: three separate glass panels with an 8 px gap. 1px inset so
    // the OS resize handles at the window edges stay reachable.
    <div
      className="flex h-full flex-col gap-2 p-px text-neutral-100"
      title={clickThrough ? 'Click-through on: clicks pass through to the app below' : undefined}
    >
      {/* Row 1: sources, actions, move / collapse / more, End (TopBar.tsx). */}
      <TopBar collapsed={collapsed} onToggleCollapsed={toggleCollapsed} className={edge} />

      {!collapsed && (
        <>
          {/* Row 2: Them's level, the live question chips, Clear and the transcript drawer. */}
          <LiveQuestionRow
            drawerOpen={drawerOpen}
            onToggleDrawer={() => setDrawerOpen((o) => !o)}
            className={edge}
          />
          <DropZone>
            {chat.open && (
              <ChatBar
                focusKey={chat.focusKey}
                onClose={() => setChat((c) => ({ ...c, open: false }))}
                className={edge}
              />
            )}
            {/* Row 3: the answer (or the full transcript) and quick actions. */}
            <GlassPanel
              padded={false}
              className={cx('relative flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 pb-3', edge)}
            >
              <StealthWarning />
              <SessionEndedBanner />
              <CloudTimeBanner />
              <EchoBanner />
              <OverlayTabs drawerOpen={drawerOpen} onCloseDrawer={() => setDrawerOpen(false)} />
              {/* Terms Them said (and the answer's) to explain, and the clipboard helper. */}
              <TermChips />
              <QuickActionBar />
              {/* Files attached while the chat is closed (e.g. queued screenshots). */}
              {!chat.open && <AttachmentTray />}
              {/* Speaking coach: talk share, pace, fillers, pauses, gentle nudges. */}
              <SpeechStrip />
            </GlassPanel>
          </DropZone>
        </>
      )}
      <ShortcutToast />
      <StealthMarker />
    </div>
  )
}
