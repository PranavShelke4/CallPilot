import { create } from 'zustand'
import type { ShortcutAction, ShortcutsState } from '@shared/shortcuts'
import { bridge } from '../lib/bridge'

interface ShortcutsStore {
  state: ShortcutsState | null
  error: string | null
  /** Action whose new binding is being recorded, if any. */
  recording: ShortcutAction | null
  load: () => Promise<void>
  subscribe: () => () => void
  startRecording: (action: ShortcutAction) => Promise<void>
  cancelRecording: () => Promise<void>
  /** Saves `accelerator` (null = disable) for the action being recorded, then ends recording. */
  commit: (accelerator: string | null) => Promise<void>
  reset: () => Promise<void>
  setError: (error: string | null) => void
}

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // Strip Electron's "Error invoking remote method 'x': Error: " prefix.
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

export const useShortcutsStore = create<ShortcutsStore>()((set, get) => ({
  state: null,
  error: null,
  recording: null,
  load: async () => {
    try {
      set({ state: await bridge().invoke('shortcuts:get') })
    } catch (error) {
      set({ error: message(error) })
    }
  },
  subscribe: () => bridge().on('shortcuts:changed', (state) => set({ state })),
  startRecording: async (action) => {
    if (get().recording) await get().cancelRecording()
    set({ recording: action, error: null })
    await bridge().invoke('shortcuts:setRecording', { recording: true })
  },
  cancelRecording: async () => {
    if (!get().recording) return
    set({ recording: null })
    await bridge().invoke('shortcuts:setRecording', { recording: false })
  },
  commit: async (accelerator) => {
    const action = get().recording
    if (!action) return
    try {
      const state = await bridge().invoke('shortcuts:update', { [action]: accelerator })
      set({ state, error: null })
    } catch (error) {
      set({ error: message(error) })
    } finally {
      set({ recording: null })
      await bridge().invoke('shortcuts:setRecording', { recording: false })
    }
  },
  reset: async () => {
    try {
      set({ state: await bridge().invoke('shortcuts:reset'), error: null })
    } catch (error) {
      set({ error: message(error) })
    }
  },
  setError: (error) => set({ error })
}))
