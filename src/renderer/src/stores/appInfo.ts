import { create } from 'zustand'
import type { AppInfo } from '@shared/types'
import { bridge } from '../lib/bridge'

type Status = 'idle' | 'loading' | 'ready' | 'error'

interface AppInfoState {
  info: AppInfo | null
  version: string | null
  status: Status
  load: () => Promise<void>
}

export const useAppInfoStore = create<AppInfoState>()((set, get) => ({
  info: null,
  version: null,
  status: 'idle',
  load: async () => {
    if (get().status === 'loading') return
    set({ status: 'loading' })
    try {
      const [info, { version }] = await Promise.all([
        bridge().invoke('app:getInfo'),
        bridge().invoke('app:getVersion')
      ])
      set({ info, version, status: 'ready' })
    } catch {
      set({ status: 'error' })
    }
  }
}))
