import { create } from 'zustand'
import type { AnswerEntry, AssistEvent } from '@shared/assist'
import { bridge } from '../lib/bridge'

interface AnswersState {
  entries: AnswerEntry[]
  /** Index of the answer on screen; null = follow the newest. */
  viewIndex: number | null
  /** Bumped when a new answer starts, so the overlay can switch to the Answer tab. */
  startedCount: number
  apply: (event: AssistEvent) => void
  view: (index: number | null) => void
  step: (delta: -1 | 1) => void
  /** Loads the history from main and follows assist events. Returns an unsubscribe function. */
  subscribe: () => () => void
}

/** The answer on screen. */
export function currentIndex(state: Pick<AnswersState, 'entries' | 'viewIndex'>): number {
  return state.viewIndex ?? state.entries.length - 1
}

export function applyAssistEvent(
  state: Pick<AnswersState, 'entries' | 'viewIndex' | 'startedCount'>,
  event: AssistEvent
): Pick<AnswersState, 'entries' | 'viewIndex' | 'startedCount'> {
  switch (event.type) {
    case 'started':
      // A new answer always comes into view.
      return {
        entries: [...state.entries, event.entry],
        viewIndex: null,
        startedCount: state.startedCount + 1
      }
    case 'delta':
      return {
        ...state,
        entries: state.entries.map((e) =>
          e.id === event.id ? { ...e, text: e.text + event.text } : e
        )
      }
    case 'state':
      return {
        ...state,
        entries: state.entries.map((e) =>
          e.id === event.id ? { ...e, state: event.state, error: event.error } : e
        )
      }
    case 'reset':
      return { entries: [], viewIndex: null, startedCount: state.startedCount }
  }
}

export const useAnswersStore = create<AnswersState>()((set, get) => ({
  entries: [],
  viewIndex: null,
  startedCount: 0,
  apply: (event) => set((state) => applyAssistEvent(state, event)),
  view: (index) => set({ viewIndex: index }),
  step: (delta) => {
    const { entries } = get()
    if (entries.length === 0) return
    const next = Math.min(entries.length - 1, Math.max(0, currentIndex(get()) + delta))
    set({ viewIndex: next === entries.length - 1 ? null : next })
  },
  subscribe: () => {
    const off = bridge().on('assist:event', (event) => get().apply(event))
    void bridge()
      .invoke('assist:getHistory')
      .then((entries) => set({ entries, viewIndex: null }))
      .catch(() => {})
    return off
  }
}))
