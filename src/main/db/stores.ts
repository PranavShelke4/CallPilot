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
