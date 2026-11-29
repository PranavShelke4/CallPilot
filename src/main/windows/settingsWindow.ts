import { BrowserWindow } from 'electron'
import { APP_NAME, SETTINGS_WINDOW } from '@shared/constants'
import { loadPage, secureWebPreferences } from './common'

let settingsWindow: BrowserWindow | null = null

export function openSettingsWindow(): BrowserWindow {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore()
    settingsWindow.focus()
    return settingsWindow
  }

  settingsWindow = new BrowserWindow({
    width: SETTINGS_WINDOW.width,
    height: SETTINGS_WINDOW.height,
    minWidth: SETTINGS_WINDOW.minWidth,
    minHeight: SETTINGS_WINDOW.minHeight,
    title: `${APP_NAME} Settings`,
    show: false,
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences()
  })

  settingsWindow.once('ready-to-show', () => settingsWindow?.show())
  settingsWindow.on('closed', () => {
    settingsWindow = null
  })

  loadPage(settingsWindow, 'settings')
  return settingsWindow
}
