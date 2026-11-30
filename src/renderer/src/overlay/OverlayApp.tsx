import { useEffect, type ReactNode } from 'react'
import { APP_NAME } from '@shared/constants'
import { CloseIcon, HideIcon, SettingsIcon } from '../components/icons'
import { bridge } from '../lib/bridge'
import { useSettingsAppearance } from '../lib/useSettingsAppearance'
import { useOverlayStore } from '../stores/overlay'
import { AskBox } from './AskBox'
import { CloudTimeBanner } from './CloudTimeBanner'
import { AttachmentTray, DropZone } from './Attachments'
import { AutoAnswerButton, CodingModeButton } from './AutoAnswerButton'
import { LevelMeter } from './LevelMeter'
import { MicButton } from './MicButton'
import { ShortcutToast } from './ShortcutToast'
import { EndSessionButton } from './EndSessionButton'
import { SessionBadge } from './SessionBadge'
import { StatusDot } from './StatusDot'
import { StealthMarker } from './StealthMarker'
import { OverlayTabs } from './OverlayTabs'
import { QuickActionBar } from './QuickActionBar'

function BarButton({
  label,
  onClick,
  danger = false,
  children
}: {
  label: string
  onClick: () => void
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`no-drag grid h-6 w-6 place-items-center rounded-md text-neutral-400 transition-colors hover:text-neutral-100 ${
        danger ? 'hover:bg-red-500/70' : 'hover:bg-white/10'
      }`}
    >
      {children}
    </button>
  )
}

export function OverlayApp() {
  const status = useOverlayStore((s) => s.status)
  const clickThrough = useOverlayStore((s) => s.clickThrough)
  const mic = useOverlayStore((s) => s.mic)
  const capturing = status === 'listening' || status === 'error'
  const subscribe = useOverlayStore((s) => s.subscribe)

  useEffect(() => subscribe(), [subscribe])
  // Theme and the overlay font size setting (answers and transcript text).
  useSettingsAppearance()

  return (
    // 1px inset so the OS resize handles at the window edges stay reachable.
    <div className="h-full p-px">
      <div
        className={`flex h-full flex-col overflow-hidden rounded-2xl border bg-neutral-900/70 text-neutral-100 shadow-2xl backdrop-blur-xl transition-colors ${
          clickThrough ? 'border-dashed border-sky-300/50' : 'border-white/10'
        }`}
        title={clickThrough ? 'Click-through on: clicks pass through to the app below' : undefined}
      >
        <header className="drag-region flex h-9 shrink-0 items-center justify-between border-b border-white/5 pr-1.5 pl-3 select-none">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold tracking-wide">{APP_NAME}</span>
            <StatusDot status={status} />
            <SessionBadge />
            <EndSessionButton />
            {capturing && <LevelMeter source="system" />}
            {capturing && mic.enabled && !mic.muted && <LevelMeter source="mic" />}
          </div>
          <div className="flex items-center gap-0.5">
            <CodingModeButton />
            <AutoAnswerButton />
            {mic.enabled && <MicButton muted={mic.muted} />}
            <BarButton label="Hide overlay" onClick={() => void bridge().invoke('overlay:hide')}>
              <HideIcon />
            </BarButton>
            <BarButton label="Settings" onClick={() => void bridge().invoke('window:openSettings')}>
              <SettingsIcon />
            </BarButton>
            <BarButton
              label="Quit CallPilot"
              danger
              onClick={() => void bridge().invoke('app:quit')}
            >
              <CloseIcon />
            </BarButton>
          </div>
        </header>

        <main className="relative flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 pb-4">
          <DropZone>
            <CloudTimeBanner />
            <OverlayTabs />
            <QuickActionBar />
            <AttachmentTray />
            <AskBox />
          </DropZone>
          <ShortcutToast />
        </main>
        <StealthMarker />
      </div>
    </div>
  )
}
