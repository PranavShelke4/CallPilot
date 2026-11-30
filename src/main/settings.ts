import { BrowserWindow } from 'electron'
import { normalizeQuickActions } from '@shared/actions'
import { DEFAULT_SETTINGS, type AppSettings, type AppSettingsPatch } from '@shared/types'
import { IpcChannels } from '@shared/ipc'
import { getSettingsStore } from './db/stores'
import { sendEvent } from './ipc/events'
import { createLogger } from './logger'

const log = createLogger('settings')

type SettingsListener = (next: AppSettings, previous: AppSettings) => void
const listeners = new Set<SettingsListener>()

export function getSettings(): AppSettings {
  // Merge with defaults so settings added in later versions get their default value.
  const merged = { ...DEFAULT_SETTINGS, ...getSettingsStore().get('settings') }
  return { ...merged, quickActions: normalizeQuickActions(merged.quickActions) }
}

/**
 * Applies a partial update, persists it, notifies main-process listeners and
 * pushes `settings:changed` to every open window.
 */
export function updateSettings(patch: AppSettingsPatch): AppSettings {
  const previous = getSettings()
  const next: AppSettings = { ...previous }
  for (const key of Object.keys(patch) as (keyof AppSettings)[]) {
    const value = patch[key]
    // null is a real value (e.g. micDeviceId = default device); only undefined means unchanged.
    if (value !== undefined) (next as Record<keyof AppSettings, unknown>)[key] = value
  }

  getSettingsStore().set('settings', next)
  log.info('Settings updated', patch)

  for (const listener of listeners) listener(next, previous)
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.SettingsChanged, next)
  }
  return next
}

/** Runs `listener` after every settings change. Returns an unsubscribe function. */
export function onSettingsChanged(listener: SettingsListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
