import { BrowserWindow } from 'electron'
import { APP_NAME } from '@shared/constants'
import { loadPage, secureWebPreferences } from './common'

let worker: BrowserWindow | null = null
let ready: Promise<void> | null = null

/**
 * The hidden window that owns audio capture. Never shown. Separate from the overlay so
 * capture keeps running whether the overlay is visible, hidden or reloading.
 */
export function ensureAudioWorker(onGone: (reason: string) => void): {
  window: BrowserWindow
  ready: Promise<void>
} {
  if (worker && !worker.isDestroyed() && ready) return { window: worker, ready }

  const win = new BrowserWindow({
    width: 200,
    height: 100,
    show: false,
    skipTaskbar: true,
    title: `${APP_NAME} Audio`,
    webPreferences: {
      ...secureWebPreferences(),
      // A hidden window is otherwise throttled, which would stall audio processing.
      backgroundThrottling: false,
      // Lets the AudioContext run without a click (the window is never interacted with).
      autoplayPolicy: 'no-user-gesture-required'
    }
  })
  worker = win
  ready = new Promise((resolve) => win.webContents.once('did-finish-load', () => resolve()))
  // Renderer crash or kill: report it so capture can restart with a fresh worker.
  win.webContents.on('render-process-gone', (_event, details) => onGone(details.reason))
  win.on('closed', () => {
    if (worker === win) {
      worker = null
      ready = null
    }
  })
  loadPage(win, 'audio')
  return { window: win, ready }
}

export function getAudioWorker(): BrowserWindow | null {
  return worker && !worker.isDestroyed() ? worker : null
}

/** Hard stop: destroying the window ends capture immediately, whatever state it is in. */
export function destroyAudioWorker(): void {
  const win = getAudioWorker()
  worker = null
  ready = null
  win?.destroy()
}
