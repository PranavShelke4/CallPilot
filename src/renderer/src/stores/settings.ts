import { create } from 'zustand'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

interface SettingsState {
  settings: AppSettings | null
  error: string | null
  load: () => Promise<void>
  update: (patch: AppSettingsPatch) => Promise<void>
  /** Follows `settings:changed` from main, so every window stays in sync. */
  subscribe: () => () => void
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const useSettingsStore = create<SettingsState>()((set) => ({
  settings: null,
  error: null,
  load: async () => {
    try {
      set({ settings: await bridge().invoke('settings:get'), error: null })
    } catch (error) {
      set({ error: message(error) })
    }
  },
  update: async (patch) => {
    try {
      set({ settings: await bridge().invoke('settings:update', patch), error: null })
    } catch (error) {
      set({ error: message(error) })
    }
  },
  subscribe: () => bridge().on('settings:changed', (settings) => set({ settings }))
}))
