import { create } from 'zustand'

/** Overlay display modes that several components switch (the ⋮ menu, the views). */
interface OverlayModes {
  /** Teleprompter: chrome hidden, the answer in large text scrolling at a reading pace. */
  teleprompter: boolean
  setTeleprompter: (on: boolean) => void
  /** The answer panel's tab, when the Context tab is on (⋮ › Context tab). */
  panelTab: 'answer' | 'context'
  setPanelTab: (tab: 'answer' | 'context') => void
}

export const useOverlayModes = create<OverlayModes>()((set) => ({
  teleprompter: false,
  setTeleprompter: (teleprompter) => set({ teleprompter }),
  panelTab: 'answer',
  setPanelTab: (panelTab) => set({ panelTab })
}))
