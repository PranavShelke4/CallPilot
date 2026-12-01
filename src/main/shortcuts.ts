/**
 * Global keyboard shortcuts.
 *
 * Bindings are DEFAULT_SHORTCUTS plus the user's overrides from shortcuts.json.
 * Registration goes through resolveRegistrations() (src/shared/shortcuts.ts), which
 * skips conflicting bindings and falls back to the default, then default+Alt, when
 * another app or the OS already owns a shortcut. The result per action is kept as
 * status so the settings page can show it.
 *
 * Every time a shortcut fires, its window effect runs here in main, and the overlay
 * gets `shortcut:action` (for the toast and for renderer-side features).
 */
import { app, BrowserWindow, globalShortcut, type WebContents } from 'electron'
import { OVERLAY_WINDOW } from '@shared/constants'
import { validateQuickActions } from '@shared/actions'
import { IpcChannels } from '@shared/ipc'
import {
  DEFAULT_SHORTCUTS,
  parseAccelerator,
  SHORTCUT_ACTIONS,
  resolveRegistrations,
  validateBindings,
  type ShortcutAction,
  type ShortcutBindings,
  type ShortcutBindingsPatch,
  type ShortcutPlatform,
  type ShortcutStatus,
  type ShortcutsState
} from '@shared/shortcuts'
import { panic, toggleListening } from './appState'
import { queueScreenshot, runAssist, runQuickAction, runScreenshot } from './assist'
import { getMicState, setMicMuted } from './audio'
import { getSettings, onSettingsChanged } from './settings'
import { getShortcutsStore } from './db/stores'
import { sendEvent } from './ipc/events'
import { createLogger } from './logger'
import {
  adjustOverlayOpacity,
  moveOverlayBy,
  moveOverlayToAdjacentDisplay,
  sendToOverlay,
  showOverlay,
  toggleClickThrough,
  toggleOverlayVisibility
} from './windows'

const log = createLogger('shortcuts')

export const SHORTCUT_PLATFORM: ShortcutPlatform =
  process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux'
    ? process.platform
    : 'other'

const STEP = OVERLAY_WINDOW.moveStep
const percent = (value: number) => `${Math.round(value * 100)}%`

/**
 * Main-process effect of each action. The return value is shown in the toast.
 * Actions without a main-side effect (clear, copy answer) are handled
 * by the overlay renderer, which also gets every action as `shortcut:action`.
 */
const handlers: Record<ShortcutAction, () => string | void> = {
  assist: () => {
    runAssist()
  },
  toggleOverlay: () => (toggleOverlayVisibility() ? 'Shown' : 'Hidden'),
  screenshot: () => {
    runScreenshot().catch((error: unknown) => {
      log.error('Screenshot failed', error)
      sendToOverlay(IpcChannels.events.OverlayToast, { text: 'Screenshot failed' })
    })
  },
  chat: () => {
    // Show the overlay and open the chat bar (under Row 2) with the cursor in it.
    showOverlay()
    sendToOverlay(IpcChannels.events.OverlayFocusAsk, {})
  },
  // The overlay clears its live question strip when it sees this action.
  clearLive: () => 'Cleared',
  // The overlay handles these itself (it knows which answer is on screen).
  answerPrev: () => {},
  answerNext: () => {},
  scrollAnswerUp: () => {},
  scrollAnswerDown: () => {},
  expandAnswer: () => 'Expanding',
  deeperAnswer: () => 'Going deeper',
  toggleMic: () => {
    const mic = getMicState()
    if (!mic.enabled) return 'Mic is off in Settings'
    return setMicMuted(!mic.muted).muted ? 'Muted' : 'Unmuted'
  },
  queueScreenshot: () => {
    queueScreenshot()
      .then((count) => {
        if (count !== null) {
          sendToOverlay(IpcChannels.events.OverlayToast, {
            text: `Screenshot queued (${count}). Ctrl+Shift+Enter to answer`
          })
        }
      })
      .catch((error: unknown) => {
        log.error('Screenshot failed', error)
        sendToOverlay(IpcChannels.events.OverlayToast, {
          text: error instanceof Error ? error.message : 'Screenshot failed'
        })
      })
  },
  toggleClickThrough: () => (toggleClickThrough() ? 'On' : 'Off'),
  toggleListening: () => (toggleListening() ? 'Listening' : 'Stopped'),
  moveUp: () => moveOverlayBy(0, -STEP),
  moveDown: () => moveOverlayBy(0, STEP),
  moveLeft: () => moveOverlayBy(-STEP, 0),
  moveRight: () => moveOverlayBy(STEP, 0),
  prevDisplay: () => moveOverlayToAdjacentDisplay(-1),
  nextDisplay: () => moveOverlayToAdjacentDisplay(1),
  opacityUp: () => percent(adjustOverlayOpacity(OVERLAY_WINDOW.opacityStep)),
  opacityDown: () => percent(adjustOverlayOpacity(-OVERLAY_WINDOW.opacityStep)),
  clearAnswer: () => {},
  copyAnswer: () => {},
  panic: () => panic()
}

let status: Record<ShortcutAction, ShortcutStatus> = Object.fromEntries(
  SHORTCUT_ACTIONS.map((a) => [a, { state: 'disabled' }])
) as Record<ShortcutAction, ShortcutStatus>
let recordingFor: WebContents | null = null
/** Quick-action shortcuts: registration per action id, and the accelerators we hold. */
let quickStatus: Record<string, ShortcutStatus> = {}
let quickAccelerators: string[] = []

function fire(action: ShortcutAction): void {
  let detail: string | undefined
  try {
    detail = handlers[action]() ?? undefined
  } catch (error) {
    log.error(`Shortcut "${action}" failed`, error)
    return
  }
  log.debug(`Fired ${action}${detail ? ` (${detail})` : ''}`)
  sendToOverlay(IpcChannels.events.ShortcutAction, { action, detail })
}

export function getBindings(): ShortcutBindings {
  const overrides = getShortcutsStore().get('overrides')
  const bindings: ShortcutBindings = { ...DEFAULT_SHORTCUTS }
  for (const action of SHORTCUT_ACTIONS) {
    const value = overrides[action]
    if (value !== undefined) bindings[action] = value
  }
  return bindings
}

export function getShortcutsState(): ShortcutsState {
  return { bindings: getBindings(), status: { ...status }, quickActions: { ...quickStatus } }
}

/**
 * Registers the quick actions' shortcuts (after the fixed ones, which take precedence).
 * There's no fallback: a shortcut another app owns is reported as failed in Settings.
 */
function registerQuickActionShortcuts(): void {
  for (const accelerator of quickAccelerators) globalShortcut.unregister(accelerator)
  quickAccelerators = []
  quickStatus = {}
  const taken = new Set(
    Object.values(status).flatMap((s) => ('accelerator' in s ? [s.accelerator] : []))
  )
  for (const action of getSettings().quickActions) {
    if (!action.shortcut) continue
    if (!action.enabled) {
      quickStatus[action.id] = { state: 'disabled' }
      continue
    }
    const parsed = parseAccelerator(action.shortcut, SHORTCUT_PLATFORM)
    if (!parsed.ok) {
      quickStatus[action.id] = { state: 'failed', reason: parsed.error }
      continue
    }
    if (taken.has(parsed.canonical)) {
      quickStatus[action.id] = {
        state: 'failed',
        reason: `${parsed.canonical} is used by another CallPilot shortcut`
      }
      continue
    }
    let ok: boolean
    try {
      ok = globalShortcut.register(parsed.canonical, () => fireQuickAction(action.id))
    } catch {
      ok = false
    }
    if (ok) {
      taken.add(parsed.canonical)
      quickAccelerators.push(parsed.canonical)
      quickStatus[action.id] = { state: 'registered', accelerator: parsed.canonical }
    } else {
      quickStatus[action.id] = {
        state: 'failed',
        reason: `${parsed.canonical} is in use by another app or the system`
      }
      log.warn(`Quick action "${action.name}": ${parsed.canonical} could not be registered`)
    }
  }
}

function fireQuickAction(id: string): void {
  const action = getSettings().quickActions.find((a) => a.id === id)
  if (!action) return
  try {
    runQuickAction(id)
  } catch (error) {
    log.error(`Quick action "${action.name}" failed`, error)
    return
  }
  log.debug(`Fired quick action ${id}`)
  sendToOverlay(IpcChannels.events.OverlayToast, { text: action.name })
}

function broadcast(): void {
  const state = getShortcutsState()
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.ShortcutsChanged, state)
  }
}

function logProblems(): void {
  for (const action of SHORTCUT_ACTIONS) {
    const s = status[action]
    if (s.state === 'fallback') log.warn(`${action}: using ${s.accelerator} instead (${s.reason})`)
    else if (s.state === 'failed') log.warn(`${action}: not registered (${s.reason})`)
    else if (s.state === 'conflict') log.warn(`${action}: same shortcut as ${s.conflictsWith}`)
  }
}

/** Unregisters everything, then registers the current bindings. */
export function registerShortcuts(): void {
  globalShortcut.unregisterAll()
  status = resolveRegistrations(getBindings(), SHORTCUT_PLATFORM, (action, accelerator) =>
    globalShortcut.register(accelerator, () => fire(action))
  )
  const registered = Object.values(status).filter(
    (s) => s.state === 'registered' || s.state === 'fallback'
  ).length
  log.info(`Registered ${registered}/${SHORTCUT_ACTIONS.length} global shortcuts`)
  logProblems()
  registerQuickActionShortcuts()
  broadcast()
}

export function unregisterShortcuts(): void {
  globalShortcut.unregisterAll()
}

/**
 * Saves a change to the bindings and re-registers. Throws (so the renderer's invoke
 * rejects) if a binding is malformed or already used by another action.
 */
export function updateShortcutBindings(patch: ShortcutBindingsPatch): ShortcutsState {
  const next = getBindings()
  for (const action of SHORTCUT_ACTIONS) {
    const value = patch[action]
    if (value !== undefined) next[action] = value
  }
  const error =
    validateBindings(next, SHORTCUT_PLATFORM) ??
    validateQuickActions(getSettings().quickActions, next, SHORTCUT_PLATFORM)
  if (error) throw new Error(error)

  const store = getShortcutsStore()
  const overrides: ShortcutBindingsPatch = {}
  for (const action of SHORTCUT_ACTIONS) {
    if (next[action] !== DEFAULT_SHORTCUTS[action]) overrides[action] = next[action]
  }
  store.set('overrides', overrides)
  log.info('Shortcut bindings updated', patch)

  if (!recordingFor) registerShortcuts()
  return getShortcutsState()
}

export function resetShortcutBindings(): ShortcutsState {
  getShortcutsStore().set('overrides', {})
  log.info('Shortcut bindings reset to defaults')
  if (!recordingFor) registerShortcuts()
  return getShortcutsState()
}

/**
 * While the settings page records a key combination, every global shortcut is
 * unregistered, otherwise pressing an existing combo would fire it instead of
 * reaching the page. Recording ends automatically if that page goes away.
 */
export function setRecording(recording: boolean, sender: WebContents): void {
  if (recording) {
    if (recordingFor) return
    recordingFor = sender
    sender.once('destroyed', () => {
      if (recordingFor === sender) setRecording(false, sender)
    })
    globalShortcut.unregisterAll()
    quickAccelerators = []
    quickStatus = Object.fromEntries(
      Object.keys(quickStatus).map((id) => [id, { state: 'suspended' } as const])
    )
    status = Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a, { state: 'suspended' }])) as Record<
      ShortcutAction,
      ShortcutStatus
    >
    log.debug('Shortcuts suspended for recording')
    broadcast()
    return
  }
  if (recordingFor !== sender) return
  recordingFor = null
  log.debug('Recording finished; re-registering shortcuts')
  registerShortcuts()
}

/** Registers shortcuts now and unregisters them all when the app quits. */
export function initShortcuts(): void {
  // Dev only: the performance harness runs a second copy of the app; it must not take your
  // global shortcuts (key presses meant for your own CallPilot would land in the test copy).
  if (!app.isPackaged && process.env['CALLPILOT_PERF'] === '1') {
    log.warn('Global shortcuts off (CALLPILOT_PERF=1)')
    return
  }
  registerShortcuts()
  // Quick actions edited in Settings: re-register their shortcuts.
  onSettingsChanged((next, previous) => {
    if (recordingFor) return
    if (JSON.stringify(next.quickActions) === JSON.stringify(previous.quickActions)) return
    registerQuickActionShortcuts()
    broadcast()
  })
  app.on('will-quit', () => {
    unregisterShortcuts()
    log.info('Unregistered all global shortcuts')
  })
}
