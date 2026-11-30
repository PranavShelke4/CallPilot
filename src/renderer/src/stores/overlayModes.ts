import { create } from 'zustand'

/** Overlay display modes that several components switch (the ⋮ menu, the views). */
interface OverlayModes {
  /** Teleprompter: chrome hidden, the answer in large text scrolling at a reading pace. */
  teleprompter: boolean
  setTeleprompter: (on: boolean) => void
}

export const useOverlayModes = create<OverlayModes>()((set) => ({
  teleprompter: false,
  setTeleprompter: (teleprompter) => set({ teleprompter })
}))
