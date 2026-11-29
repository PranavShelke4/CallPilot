import { create } from 'zustand'
import type { MicState } from '@shared/audio'
import type { OverlayStatus } from '@shared/types'
import { bridge } from '../lib/bridge'

interface OverlayState {
  status: OverlayStatus
  /** Mouse events pass through the overlay (except the drag bar while hovered). */
  clickThrough: boolean
  /** The overlay currently has keyboard focus (the user is typing in the Ask box). */
  focused: boolean
  mic: MicState
  setStatus: (status: OverlayStatus) => void
  /** Follows the overlay events from main. Returns an unsubscribe function. */
  subscribe: () => () => void
}

export const useOverlayStore = create<OverlayState>()((set) => ({
  status: 'idle',
  clickThrough: false,
  focused: false,
  mic: { enabled: true, muted: false },
  setStatus: (status) => set({ status }),
  subscribe: () => {
    void bridge()
      .invoke('audio:getMicState')
      .then((mic) => set({ mic }))
      .catch(() => {})
    const offs = [
      bridge().on('audio:micStateChanged', (mic) => set({ mic })),
      bridge().on('overlay:statusChanged', ({ status }) => set({ status })),
      bridge().on('overlay:clickThroughChanged', ({ enabled }) => set({ clickThrough: enabled })),
      bridge().on('overlay:focusChanged', ({ focused }) => set({ focused }))
    ]
    return () => offs.forEach((off) => off())
  }
}))
