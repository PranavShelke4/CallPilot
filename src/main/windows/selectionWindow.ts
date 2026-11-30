import { BrowserWindow, type Display } from 'electron'
import { APP_NAME } from '@shared/constants'
import type { ScreenRect } from '@shared/attachments'
import { loadPage, secureWebPreferences } from './common'

let finish: ((rect: ScreenRect | null) => void) | null = null

/**
 * Region select for Screenshot and ask: a transparent full-screen layer over `display`
 * (content-protected, so it never shows up in a capture). Resolves with the dragged
 * rectangle in that display's DIPs, or null for the full screen (Esc, or a click).
 */
export function selectRegion(display: Display): Promise<ScreenRect | null> {
  finish?.(null) // a layer already open: close it first
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      ...display.bounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      title: `${APP_NAME} region select`,
      webPreferences: secureWebPreferences()
    })
    win.setContentProtection(true)
    win.setAlwaysOnTop(true, 'screen-saver')

    const done = (rect: ScreenRect | null) => {
      if (finish !== done) return
      finish = null
      resolve(rect)
      if (!win.isDestroyed()) win.close()
    }
    finish = done
    win.on('closed', () => done(null))
    win.once('ready-to-show', () => {
      win.setBounds(display.bounds) // DPI changes between displays can resize it on creation
      win.show()
      win.focus()
    })
    loadPage(win, 'select')
  })
}

/** Called by the IPC handler when the layer reports the selection. */
export function finishRegionSelection(rect: ScreenRect | null): void {
  finish?.(rect)
}
