import os from 'node:os'
import { BrowserWindow, screen, type BrowserWindowConstructorOptions, type Display } from 'electron'
import { APP_NAME, OVERLAY_WINDOW } from '@shared/constants'
import { IpcChannels, type IpcEventChannel, type IpcEventPayload } from '@shared/ipc'
import type { OverlayStatus } from '@shared/types'
import { effectiveStealth } from '@shared/stealth'
import { OVERLAY_OPACITY } from '@shared/tokens'
import { getWindowStateStore } from '../db/stores'
import { sendEvent } from '../ipc/events'
import { createLogger } from '../logger'
import { forgetForeground, rememberForeground, restoreForeground } from '../platform/foreground'
import { captureExclusionSupport } from '../platform/windowsBuild'
import { getSettings, onSettingsChanged, updateSettings } from '../settings'
import { loadPage, secureWebPreferences } from './common'
import {
  adjacentDisplay,
  clampToWorkArea,
  ensureOnScreen,
  moveRectToDisplay,
  rememberBounds,
  resolveInitialBounds,
  sortDisplays,
  type OverlaySizing,
  type Rect,
  type Size
} from './overlayBounds'

const log = createLogger('overlay')

const SIZING: OverlaySizing = {
  defaultSize: { width: OVERLAY_WINDOW.defaultWidth, height: OVERLAY_WINDOW.defaultHeight },
  minSize: { width: OVERLAY_WINDOW.minWidth, height: OVERLAY_WINDOW.minHeight },
  topMargin: OVERLAY_WINDOW.topMargin
}

const SAVE_BOUNDS_DEBOUNCE_MS = 400
/** How often click-through mode checks whether the cursor is over the drag bar. */
const DRAG_BAR_POLL_MS = 150
/** Some full-screen apps push topmost windows behind them; re-assert this often. */
const REASSERT_TOP_INTERVAL_MS = 2000

let overlayWindow: BrowserWindow | null = null
let saveTimer: NodeJS.Timeout | undefined
let clickThrough = false
/** In click-through mode: the drag bar is hovered, so mouse events are captured. */
let mouseCaptured = false
let dragBarTimer: NodeJS.Timeout | undefined
/** True while the overlay is temporarily focusable because the user is typing in it. */
let focusSession = false
let captureSupportChecked = false

/**
 * The size the overlay should have, tracked here instead of read back from the window.
 * At fractional display scaling (e.g. 175%) Windows rounds every DIP -> pixel -> DIP
 * conversion up, so feeding getBounds() back into setBounds() or into the saved state
 * grows the window a few pixels per move and per launch. Only a user resize updates it.
 */
let intendedSize: Size = { ...SIZING.defaultSize }

/**
 * Logs whether setContentProtection can fully hide the overlay on this OS.
 * Windows 10 2004+ (build 19041): excluded from capture (WDA_EXCLUDEFROMCAPTURE).
 * Older Windows: shows as a black box in captures instead (WDA_MONITOR).
 */
function checkCaptureExclusionSupport(): void {
  if (captureSupportChecked) return
  captureSupportChecked = true

  const support = captureExclusionSupport(process.platform, os.release())
  switch (support.kind) {
    case 'supported':
      log.info(`Windows build ${support.build}: overlay can be excluded from screen capture`)
      break
    case 'black-box':
      log.warn(
        `Windows build ${support.build} is older than 19041 (Windows 10 2004). ` +
          'Stealth mode will show the overlay as a black box in screen shares and recordings.'
      )
      break
    case 'unknown':
      log.warn(
        `Could not read the Windows build from "${support.release}"; stealth mode may not work`
      )
      break
    case 'not-windows':
      break
  }
}

/** A session is live (listening): stealth is locked on unless the user unlocked it. */
let sessionLive = false
let stealthApplied: boolean | null = null

/**
 * Content protection: Windows 10 2004+ uses WDA_EXCLUDEFROMCAPTURE, so the overlay is left
 * out of screen shares, recordings and screenshots (older builds show a black box).
 */
function applyStealthMode(win: BrowserWindow): void {
  const enabled = effectiveStealth(getSettings(), sessionLive)
  if (enabled === stealthApplied) return
  stealthApplied = enabled
  win.setContentProtection(enabled)
  log.info(
    `Stealth mode ${enabled ? 'on' : 'off'}${enabled && !getSettings().stealthMode ? ' (locked on: live session)' : ''}`
  )
}

/** Called when listening starts or stops (the stealth lock follows it). */
export function setSessionLive(live: boolean): void {
  sessionLive = live
  const win = liveOverlay()
  if (win) applyStealthMode(win)
}

function liveOverlay(): BrowserWindow | null {
  return overlayWindow && !overlayWindow.isDestroyed() ? overlayWindow : null
}

/** The overlay window, if it exists. */
export function getOverlayWindow(): BrowserWindow | null {
  return liveOverlay()
}

/** Sends a main -> overlay event, if the overlay exists. */
export function sendToOverlay<C extends IpcEventChannel>(
  channel: C,
  payload: IpcEventPayload<C>
): void {
  const win = liveOverlay()
  if (win) sendEvent(win.webContents, channel, payload)
}

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

function initialBounds(): Rect {
  const displays = screen.getAllDisplays()
  const primary = screen.getPrimaryDisplay()
  return resolveInitialBounds(displays, primary, getWindowStateStore().get('overlay'), SIZING)
}

/** Window bounds with the tracked size instead of the (possibly drifted) reported one. */
function currentBounds(win: BrowserWindow): Rect {
  const { x, y } = win.getBounds()
  if (collapsed) return { x, y, width: intendedSize.width, height: OVERLAY_WINDOW.collapsedHeight }
  if (tall) {
    // Pop-out: 70% of the display's height, kept inside its work area.
    const area = screen.getDisplayMatching({ x, y, ...intendedSize }).workArea
    const height = Math.round(area.height * OVERLAY_WINDOW.tallFraction)
    const top = Math.min(Math.max(y, area.y), area.y + area.height - height)
    return { x, y: top, width: intendedSize.width, height }
  }
  return { x, y, ...intendedSize }
}

/** Popped out to 70% of the screen height (the answer panel's ↗). */
let tall = false

export async function setOverlayTall(value: boolean): Promise<boolean> {
  const win = liveOverlay()
  if (!win || value === tall) return tall
  tall = value
  if (tall) collapsed = false
  await animateBounds(win, currentBounds(win))
  log.info(tall ? 'Popped out (70% of the screen height)' : 'Back to normal size')
  return tall
}

/** Resize animation length (collapse / expand / pop-out). */
export const RESIZE_ANIMATION_MS = 200
let animationRun = 0

/**
 * Animates the window to `to` (ease-out, ~60 steps per second), ending on exactly `to`.
 * Positions and sizes are whole DIPs at every step, and the final setBounds uses the exact
 * target, so fractional display scaling can't make the size drift.
 */
function animateBounds(win: BrowserWindow, to: Rect): Promise<void> {
  const run = ++animationRun
  const from = win.getBounds()
  const start = Date.now()
  return new Promise((resolve) => {
    const tick = () => {
      if (win.isDestroyed() || run !== animationRun) return resolve()
      const t = Math.min(1, (Date.now() - start) / RESIZE_ANIMATION_MS)
      if (t >= 1) {
        applyBounds(win, to)
        return resolve()
      }
      const e = 1 - (1 - t) ** 3
      const lerp = (a: number, b: number) => Math.round(a + (b - a) * e)
      win.setBounds({
        x: lerp(from.x, to.x),
        y: lerp(from.y, to.y),
        width: lerp(from.width, to.width),
        height: lerp(from.height, to.height)
      })
      setTimeout(tick, 16)
    }
    tick()
  })
}

/** Collapsed to the top bar. The saved size stays the expanded one. */
let collapsed = false

/** Collapse to the top bar (animated); expanding restores the previous size. */
export async function setOverlayCollapsed(value: boolean): Promise<boolean> {
  const win = liveOverlay()
  if (!win || value === collapsed) return collapsed
  collapsed = value
  if (collapsed) tall = false
  await animateBounds(win, currentBounds(win))
  log.info(collapsed ? 'Collapsed to the top bar' : 'Expanded')
  return collapsed
}

/** Width presets: Compact 560 / Normal 760 / Wide 960 (centre kept, inside the work area). */
export function setOverlayWidth(width: number): number {
  const win = liveOverlay()
  if (!win) return intendedSize.width
  const bounds = currentBounds(win)
  const area = screen.getDisplayMatching(bounds).workArea
  const w = Math.min(Math.max(width, SIZING.minSize.width), area.width)
  const centre = bounds.x + bounds.width / 2
  intendedSize = { ...intendedSize, width: w }
  const next = clampToWorkArea(
    { ...currentBounds(win), x: Math.round(centre - w / 2) },
    area,
    SIZING.minSize
  )
  placeAt(win, next)
  log.info(`Width ${w}`)
  return w
}

export function getOverlayWidth(): number {
  return intendedSize.width
}

/**
 * Snap under webcam: top-centre of the screen with the camera (the built-in display if there
 * is one, else the primary), right at the top, so your eyes stay near the lens.
 */
export function snapUnderWebcam(): void {
  const win = liveOverlay()
  if (!win) return
  const displays = screen.getAllDisplays()
  const display = displays.find((d) => d.internal) ?? screen.getPrimaryDisplay()
  const area = display.workArea
  const { width, height } = currentBounds(win)
  placeAt(
    win,
    clampToWorkArea(
      { x: Math.round(area.x + (area.width - width) / 2), y: area.y, width, height },
      area,
      SIZING.minSize
    )
  )
  log.info(`Snapped under the webcam (${display.internal ? 'built-in' : 'primary'} display)`)
}

/** Debounced: persists bounds once the window stops moving. */
function scheduleSave(win: BrowserWindow): void {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => saveBounds(win), SAVE_BOUNDS_DEBOUNCE_MS)
}

function saveBounds(win: BrowserWindow): void {
  if (win.isDestroyed() || win.isMinimized()) return
  const { x, y } = win.getBounds()
  const bounds = { x, y, ...intendedSize } // the expanded size, even while collapsed
  const display = screen.getDisplayMatching(bounds)
  const store = getWindowStateStore()
  store.set('overlay', rememberBounds(store.get('overlay'), display, bounds))
}

/**
 * setBounds with a one-time correction: at fractional scaling (e.g. 175%) a frameless
 * transparent window can come out a DIP or two larger than asked. Measure once and ask for
 * the difference less, so the window ends up at the intended size. (One step only: no loop,
 * so it can't drift.)
 */
function applyBounds(win: BrowserWindow, bounds: Rect): void {
  win.setBounds(bounds)
  const got = win.getBounds()
  const dw = got.width - bounds.width
  const dh = got.height - bounds.height
  if ((dw > 0 && dw <= 3) || (dh > 0 && dh <= 3)) {
    win.setBounds({
      ...bounds,
      width: bounds.width - Math.max(0, Math.min(dw, 3)),
      height: bounds.height - Math.max(0, Math.min(dh, 3))
    })
  }
}

function placeAt(win: BrowserWindow, bounds: Rect): void {
  applyBounds(win, bounds)
  scheduleSave(win)
}

/** Keeps the overlay on a connected display after the monitor layout changes. */
function onDisplaysChanged(reason: string): void {
  const win = liveOverlay()
  if (!win) return
  const result = ensureOnScreen(
    currentBounds(win),
    screen.getAllDisplays(),
    screen.getPrimaryDisplay(),
    getWindowStateStore().get('overlay'),
    SIZING
  )
  const current = win.getBounds()
  if (result.bounds.x === current.x && result.bounds.y === current.y && !result.relocated) return
  if (result.relocated) log.info(`${reason}: overlay's display is gone, moving it to the primary`)
  placeAt(win, result.bounds)
}

const onDisplayRemoved = () => onDisplaysChanged('Display removed')
const onDisplayMetricsChanged = () => onDisplaysChanged('Display changed')

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

/**
 * Puts the overlay back at the top of the topmost band. Uses setAlwaysOnTop only:
 * moveTop() re-applies the window's size through DIP -> pixel rounding on Windows,
 * which would make it grow every 2 seconds at fractional scaling.
 */
function reassertTop(win: BrowserWindow): void {
  if (win.isDestroyed() || !win.isVisible()) return
  win.setAlwaysOnTop(true, 'screen-saver')
}

/**
 * Creates the overlay (or returns the existing one). `startHidden` keeps it hidden after
 * loading, e.g. when launched at sign-in; show it later from the tray or a shortcut.
 */
export function createOverlayWindow(options: { startHidden?: boolean } = {}): BrowserWindow {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow

  checkCaptureExclusionSupport()

  // WS_EX_TOOLWINDOW on Windows: hidden from Alt+Tab.
  const platformOptions: BrowserWindowConstructorOptions =
    process.platform === 'win32' ? { type: 'toolbar' } : {}

  const initial = initialBounds()
  intendedSize = { width: initial.width, height: initial.height }

  const win = new BrowserWindow({
    ...initial,
    // A little below the real minimum (enforced by clampToWorkArea): at fractional scaling the
    // OS rounds its minimum up, which would make 560 wide / 64 tall come out 1-2 DIP larger.
    minWidth: SIZING.minSize.width - 4,
    minHeight: SIZING.minSize.height - 4,
    title: APP_NAME,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    maximizable: false,
    // Clicking the overlay never takes focus from the meeting app. The Ask box opts in
    // temporarily through requestOverlayFocus().
    focusable: false,
    show: false,
    ...platformOptions,
    webPreferences: secureWebPreferences()
  })
  overlayWindow = win
  // Creating the window already drifts its size at fractional scaling; set it exactly.
  applyBounds(win, initial)

  // 'screen-saver' keeps the overlay above full-screen apps such as Zoom and Teams.
  win.setAlwaysOnTop(true, 'screen-saver')
  const topTimer = setInterval(() => reassertTop(win), REASSERT_TOP_INTERVAL_MS)
  stealthApplied = null
  applyStealthMode(win)

  const unsubscribeSettings = onSettingsChanged(() => {
    if (!win.isDestroyed()) applyStealthMode(win)
  })

  clickThrough = false
  collapsed = false
  tall = false
  mouseCaptured = false
  focusSession = false

  win.on('moved', () => scheduleSave(win))
  // 'resized' fires when the user finishes a resize (not for setBounds calls).
  win.on('resized', () => {
    const { width, height } = win.getBounds()
    // Resizing a collapsed bar changes only its width.
    intendedSize = collapsed || tall ? { ...intendedSize, width } : { width, height }
    scheduleSave(win)
  })
  win.on('blur', () => {
    // The user clicked another app while typing: they chose where focus goes.
    if (focusSession) endFocusSession(win, false)
    reassertTop(win)
  })
  win.on('close', () => {
    clearTimeout(saveTimer)
    saveBounds(win)
  })

  screen.on('display-removed', onDisplayRemoved)
  screen.on('display-metrics-changed', onDisplayMetricsChanged)

  // Never take focus away from the meeting app.
  win.once('ready-to-show', () => {
    if (!options.startHidden) win.showInactive()
  })

  win.on('closed', () => {
    clearInterval(topTimer)
    stopDragBarTracking()
    screen.off('display-removed', onDisplayRemoved)
    screen.off('display-metrics-changed', onDisplayMetricsChanged)
    unsubscribeSettings()
    overlayWindow = null
  })

  loadPage(win, 'overlay')
  return win
}

/** Shows the overlay without focusing it, creating it if needed. */
export function showOverlay(): void {
  const win = createOverlayWindow()
  if (win.isMinimized()) win.restore()
  if (!win.isVisible() && !win.webContents.isLoading()) win.showInactive()
}

export function hideOverlay(): void {
  const win = liveOverlay()
  if (!win) return
  if (focusSession) endFocusSession(win, true)
  win.hide()
}

/** Shows a hidden overlay or hides a visible one. Returns true if it is now visible. */
export function toggleOverlayVisibility(): boolean {
  if (liveOverlay()?.isVisible()) {
    hideOverlay()
    return false
  }
  showOverlay()
  return true
}

/** Updates the overlay's status dot. */
export function setOverlayStatus(status: OverlayStatus): void {
  // Every window: Settings uses it too (e.g. the stealth lock while listening).
  for (const w of BrowserWindow.getAllWindows()) {
    sendEvent(w.webContents, IpcChannels.events.OverlayStatusChanged, { status })
  }
}

// ---------------------------------------------------------------------------
// Position, opacity
// ---------------------------------------------------------------------------

/**
 * Moves the overlay by (dx, dy) pixels. It can cross onto another monitor, but always
 * stays fully inside the work area of the monitor its center ends up on.
 */
export function moveOverlayBy(dx: number, dy: number): void {
  const win = liveOverlay()
  if (!win) return
  const bounds = currentBounds(win)
  const moved = { ...bounds, x: bounds.x + dx, y: bounds.y + dy }
  const display = screen.getDisplayNearestPoint({
    x: Math.round(moved.x + moved.width / 2),
    y: Math.round(moved.y + moved.height / 2)
  })
  placeAt(win, clampToWorkArea(moved, display.workArea, SIZING.minSize))
}

/**
 * Moves the overlay to the previous (-1) or next (1) display, left to right, keeping
 * its relative position. Returns a label for the toast, e.g. "Display 2 of 3".
 */
export function moveOverlayToAdjacentDisplay(direction: 1 | -1): string {
  const win = liveOverlay()
  if (!win) return ''
  const displays = screen.getAllDisplays()
  const bounds = currentBounds(win)
  const current = screen.getDisplayMatching(bounds)
  const target: Display | null = adjacentDisplay(displays, current, direction)
  if (!target) return 'Only one display'
  placeAt(win, moveRectToDisplay(bounds, current, target, SIZING.minSize))
  const index = sortDisplays(displays).findIndex((d) => d.id === target.id)
  return `Display ${index + 1} of ${displays.length}`
}

/**
 * Opacity is the glass panels' fill (a setting the overlay applies as CSS), not the window's:
 * at 100% the panels are solid, and lowering it never fades the text.
 */
function clampOpacity(value: number): number {
  return Math.round(Math.min(OVERLAY_OPACITY.max, Math.max(OVERLAY_OPACITY.min, value)) * 100) / 100
}

/** Changes opacity by `delta` (30% to 100%). Returns the new value. */
export function adjustOverlayOpacity(delta: number): number {
  const next = clampOpacity(getSettings().overlayOpacity + delta)
  updateSettings({ overlayOpacity: next })
  return next
}

/** Sets the overlay's opacity (30% to 100%). Returns the value applied. */
export function setOverlayOpacity(value: number): number {
  const next = clampOpacity(value)
  updateSettings({ overlayOpacity: next })
  return next
}

export function getOverlayOpacity(): number {
  return getSettings().overlayOpacity
}

// ---------------------------------------------------------------------------
// Click-through
// ---------------------------------------------------------------------------

function setMouseCapture(win: BrowserWindow, capture: boolean): void {
  if (capture === mouseCaptured) return
  mouseCaptured = capture
  win.setIgnoreMouseEvents(!capture, { forward: true })
  log.debug(`Drag bar ${capture ? 'captured' : 'released'} the mouse`)
}

/**
 * While click-through is on, the drag bar stays usable: whenever the cursor is over it,
 * the overlay captures the mouse; everywhere else, clicks pass through.
 *
 * This polls the cursor from main instead of using DOM mouseenter/mouseleave. Windows
 * treats -webkit-app-region: drag as title bar, so the page doesn't reliably get hover
 * events there, and capturing the mouse turns the bar back into title bar, which can
 * fire mouseleave and flip capture back and forth.
 */
function cursorOverBar(win: BrowserWindow): boolean {
  const cursor = screen.getCursorScreenPoint()
  const b = win.getBounds()
  return (
    cursor.x >= b.x &&
    cursor.x < b.x + b.width &&
    cursor.y >= b.y &&
    cursor.y < b.y + OVERLAY_WINDOW.dragBarHeight
  )
}

function startDragBarTracking(win: BrowserWindow): void {
  stopDragBarTracking()
  dragBarTimer = setInterval(() => {
    if (win.isDestroyed() || !win.isVisible()) return
    setMouseCapture(win, cursorOverBar(win))
  }, DRAG_BAR_POLL_MS)
}

/**
 * Click-through hover from the page: Row 1 reports mouseenter / mouseleave (forwarded mouse
 * moves reach the page even while clicks pass through). A "leave" is only honoured if the
 * cursor really left the bar: capturing turns the drag handle into title bar, which can fire
 * a spurious mouseleave. The cursor poll above remains as a slower safety net.
 */
export function setTopBarHover(hover: boolean): void {
  const win = liveOverlay()
  if (!win || !clickThrough) return
  if (hover) setMouseCapture(win, true)
  else if (!cursorOverBar(win)) setMouseCapture(win, false)
}

function stopDragBarTracking(): void {
  clearInterval(dragBarTimer)
  dragBarTimer = undefined
}

/**
 * Click-through: mouse events pass to the window underneath, so the overlay can sit on
 * top of the meeting without blocking clicks. The drag bar stays interactive (see
 * startDragBarTracking). Returns true if click-through is now on.
 */
export function toggleClickThrough(): boolean {
  const win = liveOverlay()
  if (!win) return false
  clickThrough = !clickThrough
  mouseCaptured = !clickThrough
  win.setIgnoreMouseEvents(clickThrough, { forward: true })
  if (clickThrough) startDragBarTracking(win)
  else stopDragBarTracking()
  sendToOverlay(IpcChannels.events.OverlayClickThroughChanged, { enabled: clickThrough })
  log.info(`Click-through ${clickThrough ? 'on' : 'off'}`)
  return clickThrough
}

// ---------------------------------------------------------------------------
// Focus
// ---------------------------------------------------------------------------

/**
 * Called when the user clicks the Ask box. Makes the overlay focusable and focuses it,
 * remembering which app had focus so it can be given back afterwards.
 */
export function requestOverlayFocus(): boolean {
  const win = liveOverlay()
  if (!win || !win.isVisible()) return false
  if (!focusSession) {
    rememberForeground(win)
    focusSession = true
    win.setFocusable(true)
  }
  win.focus()
  sendToOverlay(IpcChannels.events.OverlayFocusChanged, { focused: true })
  return true
}

function endFocusSession(win: BrowserWindow, restore: boolean): void {
  focusSession = false
  // Order matters on Windows. setFocusable(false) itself deactivates the overlay and
  // activates the next window in z-order (usually the taskbar), and afterwards
  // isFocused() is false. So: note focus first, make it non-focusable, then hand
  // focus back last so nothing overrides it.
  const wasFocused = win.isFocused()
  win.setFocusable(false)
  if (restore && wasFocused) {
    const restored = restoreForeground()
    log.debug(`Focus returned to ${restored ? 'the previous app' : 'the next window (fallback)'}`)
  } else {
    forgetForeground()
  }
  sendToOverlay(IpcChannels.events.OverlayFocusChanged, { focused: false })
  // Changing focusability can reset z-order on Windows; put it back on top.
  reassertTop(win)
}

/**
 * Called on Escape or when the Ask box loses focus. Makes the overlay non-focusable
 * again and, if `restore` is set and the overlay still has focus, re-activates the
 * app that had focus before.
 */
export function releaseOverlayFocus(restore: boolean): void {
  const win = liveOverlay()
  if (!win || !focusSession) return
  endFocusSession(win, restore)
}
