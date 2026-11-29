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
import { IpcChannels } from '@shared/ipc'
import {
  DEFAULT_SHORTCUTS,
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
import { pauseAllCapture } from './audio'
import { getShortcutsStore } from './db/stores'
import { sendEvent } from './ipc/events'
import { createLogger } from './logger'
import {
  adjustOverlayOpacity,
  hideOverlay,
  moveOverlayBy,
  moveOverlayToAdjacentDisplay,
  sendToOverlay,
  setOverlayStatus,
  toggleClickThrough,
  toggleOverlayVisibility
} from './windows'

const log = createLogger('shortcuts')

const PLATFORM: ShortcutPlatform =
  process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux'
    ? process.platform
    : 'other'

const STEP = OVERLAY_WINDOW.moveStep
const percent = (value: number) => `${Math.round(value * 100)}%`

/**
 * Main-process effect of each action. The return value is shown in the toast.
 * Actions without a main-side effect yet (assist, screenshot, listening, clear) are
 * handled by the overlay renderer when those features exist.
 */
const handlers: Record<ShortcutAction, () => string | void> = {
  assist: () => {},
  toggleOverlay: () => (toggleOverlayVisibility() ? 'Shown' : 'Hidden'),
  screenshot: () => {},
  toggleClickThrough: () => (toggleClickThrough() ? 'On' : 'Off'),
  toggleListening: () => {},
  moveUp: () => moveOverlayBy(0, -STEP),
  moveDown: () => moveOverlayBy(0, STEP),
  moveLeft: () => moveOverlayBy(-STEP, 0),
  moveRight: () => moveOverlayBy(STEP, 0),
  prevDisplay: () => moveOverlayToAdjacentDisplay(-1),
  nextDisplay: () => moveOverlayToAdjacentDisplay(1),
  opacityUp: () => percent(adjustOverlayOpacity(OVERLAY_WINDOW.opacityStep)),
  opacityDown: () => percent(adjustOverlayOpacity(-OVERLAY_WINDOW.opacityStep)),
  clearAnswer: () => {},
  panic: () => {
    hideOverlay()
    pauseAllCapture()
    setOverlayStatus('idle')
  }
}

let status: Record<ShortcutAction, ShortcutStatus> = Object.fromEntries(
  SHORTCUT_ACTIONS.map((a) => [a, { state: 'disabled' }])
) as Record<ShortcutAction, ShortcutStatus>
let recordingFor: WebContents | null = null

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
  return { bindings: getBindings(), status: { ...status } }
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
  status = resolveRegistrations(getBindings(), PLATFORM, (action, accelerator) =>
    globalShortcut.register(accelerator, () => fire(action))
  )
  const registered = Object.values(status).filter(
    (s) => s.state === 'registered' || s.state === 'fallback'
  ).length
  log.info(`Registered ${registered}/${SHORTCUT_ACTIONS.length} global shortcuts`)
  logProblems()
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
  const error = validateBindings(next, PLATFORM)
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
  registerShortcuts()
  app.on('will-quit', () => {
    unregisterShortcuts()
    log.info('Unregistered all global shortcuts')
  })
}
