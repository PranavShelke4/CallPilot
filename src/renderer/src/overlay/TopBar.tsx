/**
 * Overlay row 1 (SPEC B3): a 56 px glass bar with 40 px buttons and 8 px gaps.
 *
 *   [system audio] [mic]  [Answer Ctrl ↵] [Screenshot Ctrl ⇧ ↵] [Chat Ctrl ⇧ Space]  [Pause]
 *   ........................................  [✥ move] [⤡ collapse] [⋮ more] [End]
 *
 * Source buttons: the dot is red while capturing, amber while (re)connecting, grey when muted
 * or off; a click mutes / unmutes. Keycaps show the live shortcut bindings.
 */
import { BUILTIN_ACTION_INFO, normalizeQuickActions } from '@shared/actions'
import { allPlaybooks } from '@shared/playbooks'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AudioSource, AudioSourceStates, SourceState } from '@shared/audio'
import { SESSION_MODE_LABELS, SESSION_MODES, type SessionMode } from '@shared/answers'
import type { SessionInfo } from '@shared/sessions'
import type { ShortcutAction, ShortcutsState } from '@shared/shortcuts'
import { SHORTCUT_LABELS } from '@shared/shortcuts'
import type { AppSettings } from '@shared/types'
import {
  cx,
  DangerButton,
  GlassPanel,
  IconButton,
  KeyCap,
  PillButton,
  Segmented,
  Select,
  Toggle,
  type StatusTone
} from '@ui'
import {
  CollapseIcon,
  MicIcon,
  MicOffIcon,
  MonitorIcon,
  MoreIcon,
  MoveIcon,
  PlayIcon
} from '../components/icons'
import { bridge } from '../lib/bridge'
import { OVERLAY_FONT_SIZE, OVERLAY_WIDTHS } from '@shared/tokens'
import { useOverlayModes } from '../stores/overlayModes'
import { FOCUS_ASK_EVENT } from './chatEvents'
import { PhoneIndicator, PhonePairView } from './PhonePairing'
import { usePhoneStatus } from './usePhoneStatus'

type WidthPreset = keyof typeof OVERLAY_WIDTHS
/** The preset nearest to a width. */
function presetFor(width: number): WidthPreset {
  const presets = Object.entries(OVERLAY_WIDTHS) as [WidthPreset, number][]
  return presets.reduce((best, p) =>
    Math.abs(p[1] - width) < Math.abs(best[1] - width) ? p : best
  )[0]
}

const PLATFORM: 'darwin' | 'win32' = navigator.userAgent.includes('Mac') ? 'darwin' : 'win32'

const TONE: Record<SourceState, StatusTone> = {
  capturing: 'recording',
  reconnecting: 'reconnecting',
  muted: 'idle',
  off: 'idle'
}
const STATE_LABEL: Record<SourceState, string> = {
  capturing: 'capturing',
  reconnecting: 'reconnecting',
  muted: 'muted',
  off: 'off'
}

// --- live state hooks ---------------------------------------------------------------------

function useSources(): AudioSourceStates | null {
  const [states, setStates] = useState<AudioSourceStates | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('audio:getSources')
      .then(setStates)
      .catch(() => {})
    return bridge().on('audio:sourcesChanged', setStates)
  }, [])
  return states
}

function useShortcuts(): ShortcutsState | null {
  const [state, setState] = useState<ShortcutsState | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('shortcuts:get')
      .then(setState)
      .catch(() => {})
    return bridge().on('shortcuts:changed', setState)
  }, [])
  return state
}

/**
 * The shortcut to show for an action: the one actually registered (it may be a fallback),
 * otherwise the saved binding. Null if the action has no shortcut.
 */
function accelerator(state: ShortcutsState | null, action: ShortcutAction): string | null {
  const s = state?.status[action]
  if (s && (s.state === 'registered' || s.state === 'fallback')) return s.accelerator
  return state?.bindings[action] ?? null
}

function useListening(): boolean {
  const [listening, setListening] = useState(false)
  useEffect(() => {
    void bridge()
      .invoke('listening:get')
      .then(setListening)
      .catch(() => {})
    return bridge().on('listening:changed', ({ listening }) => setListening(listening))
  }, [])
  return listening
}

function useSession(): SessionInfo | null {
  const [session, setSession] = useState<SessionInfo | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('session:get')
      .then(setSession)
      .catch(() => {})
    return bridge().on('session:started', setSession)
  }, [])
  return session
}

function useSettings(): AppSettings | null {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then(setSettings)
      .catch(() => {})
    return bridge().on('settings:changed', setSettings)
  }, [])
  return settings
}

// --- pieces -------------------------------------------------------------------------------

function SourceButton({ source, state }: { source: AudioSource; state: SourceState }) {
  const name = source === 'system' ? 'System audio' : 'Microphone'
  const muted = state === 'muted'
  const icon =
    source === 'system' ? (
      <MonitorIcon width={18} height={18} />
    ) : muted ? (
      <MicOffIcon width={18} height={18} />
    ) : (
      <MicIcon width={18} height={18} />
    )
  return (
    <IconButton
      size="lg"
      icon={icon}
      label={`${name}: ${STATE_LABEL[state]}. Click to ${muted ? 'unmute' : 'mute'}.`}
      status={TONE[state]}
      active={!muted && state !== 'off'}
      onClick={() => void bridge().invoke('audio:setMuted', { source, muted: !muted })}
      className="no-drag shrink-0"
    />
  )
}

/** End with an inline "End session? Yes / No" (no native dialog: it would steal focus). */
function EndControl({
  ended,
  onConfirming
}: {
  ended: boolean
  onConfirming: (confirming: boolean) => void
}) {
  const [confirming, setConfirmingState] = useState(false)
  const [busy, setBusy] = useState(false)
  const setConfirming = (value: boolean) => {
    setConfirmingState(value)
    onConfirming(value)
  }
  // After End: the same slot starts a new session.
  if (ended) {
    return (
      <PillButton
        size="lg"
        variant="accent"
        label="Start"
        icon={<PlayIcon width={12} height={12} />}
        title="Start a new session and listen"
        onClick={() => void bridge().invoke('listening:set', { listening: true })}
        className="no-drag shrink-0"
      />
    )
  }
  if (!confirming) {
    return (
      <DangerButton
        size="lg"
        label={busy ? 'Ending…' : 'End'}
        disabled={busy}
        title="End the session and write notes"
        onClick={() => setConfirming(true)}
        className="no-drag shrink-0"
      />
    )
  }
  return (
    <span
      role="group"
      aria-label="Confirm ending the session"
      className="no-drag flex h-10 shrink-0 items-center gap-1.5 rounded-pill whitespace-nowrap border border-danger/50 bg-danger/15 pr-1 pl-3 text-label font-medium"
    >
      End session?
      <button
        type="button"
        autoFocus
        onClick={() => {
          setConfirming(false)
          setBusy(true)
          void bridge()
            .invoke('session:end')
            .finally(() => setBusy(false))
        }}
        className="cp-focus h-8 rounded-pill bg-danger px-3 text-danger-fg hover:bg-danger-hover"
      >
        Yes
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="cp-focus h-8 rounded-pill px-3 text-fg hover:bg-hover"
      >
        No
      </button>
    </span>
  )
}

function MenuRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-4 px-3 text-label">
      <span className="text-fg">{label}</span>
      {children}
    </div>
  )
}

function MenuItem({
  label,
  onClick,
  disabled,
  hint
}: {
  label: string
  onClick?: () => void
  disabled?: boolean
  hint?: string | undefined
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="cp-focus flex h-9 w-full items-center justify-between rounded-control px-3 text-left text-label text-fg hover:bg-hover disabled:cursor-default disabled:text-subtle disabled:hover:bg-transparent"
    >
      {label}
      {hint && <span className="text-caption text-subtle">{hint}</span>}
    </button>
  )
}

function MoreMenu({
  settings,
  shortcuts,
  listening,
  ended,
  phoneDevices,
  startInPhone,
  onClose
}: {
  settings: AppSettings | null
  shortcuts: ShortcutsState | null
  listening: boolean
  ended: boolean
  phoneDevices: number
  /** Opened from Row 1's phone indicator: straight to Pair phone. */
  startInPhone: boolean
  onClose: () => void
}) {
  const [opacity, setOpacity] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [help, setHelp] = useState(false)
  const [actionsView, setActionsView] = useState(false)
  const setPanelTab = useOverlayModes((s) => s.setPanelTab)
  const [phoneView, setPhoneView] = useState(startInPhone)
  const [widthPreset, setWidthPreset] = useState<WidthPreset>('normal')
  useEffect(() => {
    void bridge()
      .invoke('overlay:getWidth')
      .then((w) => setWidthPreset(presetFor(w)))
      .catch(() => {})
  }, [])
  useEffect(() => {
    void bridge()
      .invoke('overlay:getOpacity')
      .then(setOpacity)
      .catch(() => {})
  }, [])
  const update = (patch: Partial<AppSettings>) => {
    setError(null)
    bridge()
      .invoke('settings:update', patch)
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
      )
  }

  if (help) {
    const actions: ShortcutAction[] = [
      'assist',
      'screenshot',
      'chat',
      'toggleListening',
      'toggleOverlay',
      'toggleClickThrough',
      'panic'
    ]
    return (
      <div className="flex flex-col gap-1 p-2">
        <p className="px-3 pt-1 text-label font-semibold text-fg">Shortcuts</p>
        {actions.map((a) => {
          const acc = accelerator(shortcuts, a)
          return (
            <MenuRow key={a} label={SHORTCUT_LABELS[a]}>
              {acc ? (
                <KeyCap shortcut={acc} platform={PLATFORM} />
              ) : (
                <span className="text-caption text-subtle">Not set</span>
              )}
            </MenuRow>
          )
        })}
        <p className="px-3 pt-1 text-caption text-muted">
          Change them in Settings &gt; General &gt; Shortcuts.
        </p>
        <MenuItem label="Back" onClick={() => setHelp(false)} />
      </div>
    )
  }

  if (phoneView) return <PhonePairView onBack={() => setPhoneView(false)} />

  if (actionsView) {
    const mode = settings?.sessionMode ?? 'general'
    const actions = normalizeQuickActions(settings?.quickActions)
    return (
      <div role="menu" aria-label="Actions" className="flex flex-col gap-0.5 p-2">
        <p className="px-3 pt-1 pb-0.5 text-label font-semibold text-fg">Actions</p>
        {actions.map((action) => {
          const modes = action.builtin ? BUILTIN_ACTION_INFO[action.builtin].modes : undefined
          const offMode = modes && !modes.includes(mode)
          return (
            <MenuRow key={action.id} label={action.name}>
              <span className="flex items-center gap-2">
                {offMode && (
                  <span className="text-caption text-subtle">
                    {modes.map((m) => SESSION_MODE_LABELS[m]).join(', ')}
                  </span>
                )}
                {action.shortcut && <KeyCap shortcut={action.shortcut} platform={PLATFORM} />}
                <button
                  type="button"
                  role="menuitem"
                  aria-label={`Run ${action.name}`}
                  onClick={() => {
                    onClose()
                    if (action.builtin === 'ask') window.dispatchEvent(new Event(FOCUS_ASK_EVENT))
                    else void bridge().invoke('assist:runAction', { id: action.id })
                  }}
                  className="cp-focus h-7 rounded-control px-2.5 text-label text-accent hover:bg-hover"
                >
                  Run
                </button>
              </span>
            </MenuRow>
          )
        })}
        <p className="px-3 pt-1 text-caption text-muted">
          Shortcuts and the bar: Settings &gt; Playbooks.
        </p>
        <MenuItem label="Back" onClick={() => setActionsView(false)} />
      </div>
    )
  }

  const playbooks = allPlaybooks(settings?.playbooks ?? [])

  return (
    <div role="menu" className="flex flex-col gap-0.5 p-2">
      <MenuItem
        label={listening ? 'Pause listening' : ended ? 'Start a new session' : 'Resume listening'}
        hint={listening ? 'Session stays open' : undefined}
        onClick={() => {
          onClose()
          void bridge().invoke('listening:set', { listening: !listening })
        }}
      />
      <MenuItem label="Actions" hint="›" onClick={() => setActionsView(true)} />
      <div className="my-1 h-px bg-glass-border" />
      <MenuRow label="Playbook">
        <Select<string>
          label="Playbook"
          value={settings?.activePlaybookId ?? ''}
          disabled={!settings}
          onChange={(id) => {
            setError(null)
            bridge()
              .invoke('playbooks:use', { id: id || null })
              .catch((e: unknown) =>
                setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
              )
          }}
          options={[
            { value: '', label: 'None' },
            ...playbooks.map((p) => ({ value: p.id, label: p.name }))
          ]}
          className="w-40"
        />
      </MenuRow>
      <MenuRow label="Mode">
        <Select<SessionMode>
          label="Mode"
          value={settings?.sessionMode ?? 'general'}
          disabled={!settings}
          onChange={(sessionMode) => update({ sessionMode })}
          options={SESSION_MODES.map((m) => ({ value: m, label: SESSION_MODE_LABELS[m] }))}
          className="w-40"
        />
      </MenuRow>
      <MenuRow label="Auto Answer">
        <Toggle
          checked={settings?.autoAnswer ?? false}
          disabled={!settings}
          onChange={(autoAnswer) => update({ autoAnswer })}
        />
      </MenuRow>
      <MenuRow label="Context tab">
        <Toggle
          checked={settings?.contextTab ?? false}
          disabled={!settings}
          onChange={(contextTab) => {
            update({ contextTab })
            // Turned on: show it right away.
            setPanelTab(contextTab ? 'context' : 'answer')
          }}
        />
      </MenuRow>
      <MenuRow label="Coding mode">
        <Toggle
          checked={settings?.codingMode ?? false}
          disabled={!settings}
          onChange={(codingMode) => update({ codingMode })}
        />
      </MenuRow>
      <MenuRow label="Stealth">
        <Toggle
          checked={settings?.stealthMode ?? true}
          disabled={!settings}
          onChange={(stealthMode) => update({ stealthMode })}
        />
      </MenuRow>
      <MenuRow label="Width">
        <Segmented<WidthPreset>
          label="Overlay width"
          size="sm"
          value={widthPreset}
          onChange={(preset) => {
            setWidthPreset(preset)
            void bridge()
              .invoke('overlay:setWidth', { width: OVERLAY_WIDTHS[preset] })
              .catch(() => {})
          }}
          options={[
            { value: 'compact', label: 'Compact' },
            { value: 'normal', label: 'Normal' },
            { value: 'wide', label: 'Wide' }
          ]}
        />
      </MenuRow>
      <MenuRow label="Text size">
        <span className="flex items-center gap-2">
          <input
            type="range"
            aria-label="Overlay text size"
            min={OVERLAY_FONT_SIZE.min}
            max={OVERLAY_FONT_SIZE.max}
            step={1}
            value={settings?.overlayFontSize ?? OVERLAY_FONT_SIZE.default}
            disabled={!settings}
            onChange={(e) => update({ overlayFontSize: Number(e.target.value) })}
            className="w-28 accent-[var(--cp-accent)]"
          />
          <span className="w-9 text-right text-caption text-muted tabular-nums">
            {settings?.overlayFontSize ?? OVERLAY_FONT_SIZE.default}px
          </span>
        </span>
      </MenuRow>
      <MenuRow label="Opacity">
        <span className="flex items-center gap-2">
          <input
            type="range"
            aria-label="Overlay opacity"
            min={0.3}
            max={1}
            step={0.05}
            value={opacity}
            onChange={(e) => {
              const value = Number(e.target.value)
              setOpacity(value)
              void bridge().invoke('overlay:setOpacity', { opacity: value })
            }}
            className="w-28 accent-[var(--cp-accent)]"
          />
          <span className="w-9 text-right text-caption text-muted tabular-nums">
            {Math.round(opacity * 100)}%
          </span>
        </span>
      </MenuRow>
      {error && (
        <p role="alert" className="px-3 py-1 text-caption text-danger">
          {error}
        </p>
      )}
      <div className="my-1 h-px bg-glass-border" />
      <MenuItem
        label="Teleprompter"
        hint="Large text, auto-scroll"
        onClick={() => {
          onClose()
          useOverlayModes.getState().setTeleprompter(true)
        }}
      />
      <MenuItem
        label="Snap under webcam"
        hint="Top centre"
        onClick={() => {
          onClose()
          void bridge().invoke('overlay:snapUnderWebcam')
        }}
      />
      <MenuItem
        label="Pair phone"
        hint={phoneDevices > 0 ? `${phoneDevices} connected ›` : '›'}
        onClick={() => setPhoneView(true)}
      />
      <MenuItem
        label="Settings"
        onClick={() => {
          onClose()
          void bridge().invoke('window:openSettings')
        }}
      />
      <MenuItem label="Help" onClick={() => setHelp(true)} />
      {import.meta.env.DEV && <MockAnswersToggle />}
    </div>
  )
}

/** Dev only: canned answers streamed token by token instead of the AI provider. */
function MockAnswersToggle() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    void bridge()
      .invoke('dev:mockAnswersGet')
      .then(setOn)
      .catch(() => {})
  }, [])
  return (
    <MenuRow label="Mock answers (dev)">
      <Toggle
        checked={on}
        onChange={(next) =>
          void bridge()
            .invoke('dev:mockAnswers', { on: next })
            .then(setOn)
            .catch(() => {})
        }
      />
    </MenuRow>
  )
}

// --- the bar ------------------------------------------------------------------------------

export function TopBar({
  collapsed,
  onToggleCollapsed,
  className
}: {
  collapsed: boolean
  onToggleCollapsed: () => void
  className?: string
}) {
  const sources = useSources()
  const shortcuts = useShortcuts()
  const listening = useListening()
  const session = useSession()
  const settings = useSettings()
  const [menuOpen, setMenuOpen] = useState(false)
  const phone = usePhoneStatus()
  const [menuPhone, setMenuPhone] = useState(false)
  const ended = !!session?.endedAt
  const [confirming, setConfirming] = useState(false)
  const barRef = useRef<HTMLDivElement>(null)

  // Keycap hints show only when everything fits (narrow window, larger text, the End
  // confirmation or the Start button can need their room).
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const fit = () => {
      bar.classList.remove('cp-tight')
      if (bar.scrollWidth > bar.clientWidth + 1) bar.classList.add('cp-tight')
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [confirming, ended, shortcuts, settings?.overlayFontSize])
  const menuRef = useRef<HTMLDivElement>(null)

  // Close the menu on a click outside it or Escape.
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const hint = (action: ShortcutAction) => {
    const acc = accelerator(shortcuts, action)
    return acc ? { shortcut: acc, platform: PLATFORM } : {}
  }

  return (
    <GlassPanel
      padded={false}
      className={cx('relative z-20 h-14 shrink-0', className)}
      // Click-through: the bar stays clickable while the pointer is over it.
      onMouseEnter={() => void bridge().invoke('overlay:topBarHover', { hover: true })}
      onMouseLeave={() => void bridge().invoke('overlay:topBarHover', { hover: false })}
    >
      <div
        ref={barRef}
        className="cp-bar flex h-full items-center gap-2 px-2 whitespace-nowrap select-none"
      >
        <SourceButton source="system" state={sources?.system ?? 'off'} />
        <SourceButton source="mic" state={sources?.mic ?? 'off'} />

        <PillButton
          size="lg"
          label="Answer"
          {...hint('assist')}
          title="Answer what's being asked"
          onClick={() => void bridge().invoke('assist:run', {})}
          className="no-drag shrink-0"
        />
        <PillButton
          size="lg"
          label="Screenshot"
          {...hint('screenshot')}
          title="Screenshot and ask about it"
          onClick={() =>
            void bridge()
              .invoke('screenshot:capture')
              .catch(() => {})
          }
          className="no-drag shrink-0"
        />
        <PillButton
          size="lg"
          label="Chat"
          {...hint('chat')}
          title="Chat: ask anything, with the whole conversation as context"
          onClick={() => window.dispatchEvent(new Event(FOCUS_ASK_EVENT))}
          className="no-drag shrink-0"
        />

        <span className="flex-1" />

        <PhoneIndicator
          status={phone}
          onClick={() => {
            if (collapsed) onToggleCollapsed()
            setMenuPhone(true)
            setMenuOpen(true)
          }}
        />
        <span
          className="drag-region grid h-10 w-10 shrink-0 cursor-move place-items-center rounded-pill text-muted hover:bg-hover"
          title="Drag to move"
          aria-label="Move"
        >
          <MoveIcon width={18} height={18} />
        </span>
        <IconButton
          size="lg"
          icon={<CollapseIcon width={16} height={16} />}
          label={collapsed ? 'Expand' : 'Collapse to this bar'}
          active={collapsed}
          onClick={onToggleCollapsed}
          className="no-drag shrink-0"
        />
        <div ref={menuRef} className="no-drag relative shrink-0">
          <IconButton
            size="lg"
            icon={<MoreIcon width={18} height={18} />}
            label="More"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            active={menuOpen}
            onClick={() => {
              // The menu opens below the bar: expand first if collapsed.
              if (!menuOpen && collapsed) onToggleCollapsed()
              setMenuPhone(false)
              setMenuOpen((o) => !o)
            }}
          />
          {menuOpen && (
            <div className="absolute top-12 right-0 w-72 rounded-pop border border-glass-border bg-glass-strong shadow-pop backdrop-blur-strong">
              <MoreMenu
                key={menuPhone ? 'phone' : 'menu'}
                startInPhone={menuPhone}
                phoneDevices={phone?.devices ?? 0}
                settings={settings}
                shortcuts={shortcuts}
                listening={listening}
                ended={ended}
                onClose={() => setMenuOpen(false)}
              />
            </div>
          )}
        </div>
        <EndControl ended={ended} onConfirming={setConfirming} />
      </div>
    </GlassPanel>
  )
}
