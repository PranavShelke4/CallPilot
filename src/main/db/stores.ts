import { app } from 'electron'
import Store from 'electron-store'
import type { ShortcutBindingsPatch } from '@shared/shortcuts'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import type { OverlayWindowState } from '../windows/overlayBounds'

/**
 * electron-store instances. Files live in the app's userData folder
 * (%APPDATA%/CallPilot on Windows). Created lazily on first use.
 */

interface SettingsSchema {
  settings: AppSettings
}

interface WindowStateSchema {
  overlay: OverlayWindowState
}

interface ShortcutsSchema {
  /** Only the user's changes. Actions not listed here use DEFAULT_SHORTCUTS. */
  overrides: ShortcutBindingsPatch
}

let settingsStore: Store<SettingsSchema> | null = null
let windowStateStore: Store<WindowStateSchema> | null = null
let shortcutsStore: Store<ShortcutsSchema> | null = null

/** shortcuts.json: user-customised global shortcut bindings. */
export function getShortcutsStore(): Store<ShortcutsSchema> {
  shortcutsStore ??= new Store<ShortcutsSchema>({
    name: 'shortcuts',
    defaults: { overrides: {} },
    clearInvalidConfig: true
  })
  return shortcutsStore
}

/**
 * Logs an error if a store was created outside the pinned data folder (it was opened
 * before userData.ts ran). Called once at startup.
 */
export function checkStoreLocations(): string[] {
  const userData = app.getPath('userData')
  return [settingsStore, windowStateStore, shortcutsStore]
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .map((s) => s.path)
    .filter((path) => !path.startsWith(userData))
}

/** settings.json: user preferences. */
export function getSettingsStore(): Store<SettingsSchema> {
  settingsStore ??= new Store<SettingsSchema>({
    name: 'settings',
    defaults: { settings: DEFAULT_SETTINGS },
    clearInvalidConfig: true
  })
  return settingsStore
}

/** window-state.json: window positions and sizes. */
export function getWindowStateStore(): Store<WindowStateSchema> {
  windowStateStore ??= new Store<WindowStateSchema>({
    name: 'window-state',
    defaults: { overlay: { byDisplay: {} } },
    clearInvalidConfig: true
  })
  return windowStateStore
}
