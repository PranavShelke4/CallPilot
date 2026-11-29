import { app, BrowserWindow } from 'electron'
import { IpcChannels } from '@shared/ipc'
import type { Platform } from '@shared/types'
import { APP_NAME } from '@shared/constants'
import { getSettings, updateSettings } from '../settings'
import {
  getShortcutsState,
  resetShortcutBindings,
  setRecording,
  updateShortcutBindings
} from '../shortcuts'
import {
  hideOverlay,
  openSettingsWindow,
  releaseOverlayFocus,
  requestOverlayFocus
} from '../windows'
import { registerHandler } from './registry'

const { invoke: ch } = IpcChannels

function currentPlatform(): Platform {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

export function registerIpcHandlers(): void {
  registerHandler(ch.AppGetVersion, () => ({ version: app.getVersion() }))

  registerHandler(ch.AppGetInfo, () => ({
    name: APP_NAME,
    platform: currentPlatform()
  }))

  registerHandler(ch.AppQuit, () => {
    app.quit()
  })

  registerHandler(ch.OverlayHide, () => {
    hideOverlay()
  })

  registerHandler(ch.OverlayRequestFocus, () => ({ focused: requestOverlayFocus() }))

  registerHandler(ch.OverlayReleaseFocus, ({ restore }) => {
    releaseOverlayFocus(restore)
  })

  registerHandler(ch.SettingsGet, () => getSettings())

  registerHandler(ch.SettingsUpdate, (patch) => updateSettings(patch))

  registerHandler(ch.ShortcutsGet, () => getShortcutsState())

  registerHandler(ch.ShortcutsUpdate, (patch) => updateShortcutBindings(patch))

  registerHandler(ch.ShortcutsReset, () => resetShortcutBindings())

  registerHandler(ch.ShortcutsSetRecording, ({ recording }, event) => {
    setRecording(recording, event.sender)
  })

  registerHandler(ch.WindowOpenSettings, () => {
    openSettingsWindow()
  })

  registerHandler(ch.WindowCloseSelf, (_payload, event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
}
