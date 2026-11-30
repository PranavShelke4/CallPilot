import { create } from 'zustand'
import {
  ANSWER_HISTORY_LIMIT,
  type AnswerEntry,
  type AssistEvent,
  type DetectedQuestion
} from '@shared/assist'
import type { QuickAction } from '@shared/actions'
import type { AttachmentInfo } from '@shared/attachments'
import type { ShortcutsState } from '@shared/shortcuts'
import type { AppSettings } from '@shared/types'
import { bridge } from '../lib/bridge'

interface AnswersState {
  entries: AnswerEntry[]
  /** Index of the answer on screen; null = follow the newest. */
  viewIndex: number | null
  /** Bumped when a new answer starts, so the overlay can switch to the Answer tab. */
  startedCount: number
  /** The latest question Them asked (question detector), or null. */
  detected: DetectedQuestion | null
  /** Auto Answer setting (mirrors main's settings). */
  autoAnswer: boolean
  /** Coding mode setting (mirrors main's settings). */
  codingMode: boolean
  setCodingMode: (on: boolean) => void
  /** Quick actions shown under the answer panel (enabled ones), in order. */
  quickActions: QuickAction[]
  /** Registered shortcut per quick action id (for button tooltips). */
  quickShortcuts: Record<string, string>
  /** Files dropped on the overlay, waiting for the next request. */
  pending: AttachmentInfo[]
  /** Last problem attaching a file (cleared after a few seconds). */
  attachError: string | null
  setAttachError: (message: string | null) => void
  setAutoAnswer: (on: boolean) => void
  apply: (event: AssistEvent) => void
  view: (index: number | null) => void
  step: (delta: -1 | 1) => void
  /** Loads the history from main and follows assist events. Returns an unsubscribe function. */
  subscribe: () => () => void
}

/**
 * The detected question still waiting for an answer (shown as "Answer this"), or null once an
 * answer newer than it exists (e.g. Auto Answer already answered it).
 */
export function pendingQuestion(
  state: Pick<AnswersState, 'entries' | 'detected'>
): DetectedQuestion | null {
  const { detected } = state
  const newest = state.entries[state.entries.length - 1]
  if (!detected || (newest && newest.createdAt >= detected.detectedAt)) return null
  return detected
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
        // Same limit as the main process, so a long session doesn't keep every answer.
        entries: [...state.entries, event.entry].slice(-ANSWER_HISTORY_LIMIT),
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

function fromSettings(
  settings: AppSettings
): Pick<AnswersState, 'autoAnswer' | 'codingMode' | 'quickActions'> {
  return {
    autoAnswer: settings.autoAnswer,
    codingMode: settings.codingMode,
    quickActions: settings.quickActions.filter((a) => a.enabled)
  }
}

function shortcutLabels(state: ShortcutsState): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const [id, status] of Object.entries(state.quickActions ?? {})) {
    if ('accelerator' in status) labels[id] = status.accelerator
  }
  return labels
}

let attachErrorTimer: ReturnType<typeof setTimeout> | undefined

export const useAnswersStore = create<AnswersState>()((set, get) => ({
  entries: [],
  viewIndex: null,
  startedCount: 0,
  detected: null,
  autoAnswer: false,
  codingMode: false,
  setCodingMode: (on) => {
    set({ codingMode: on })
    void bridge()
      .invoke('settings:update', { codingMode: on })
      .catch(() => set({ codingMode: !on }))
  },
  quickActions: [],
  quickShortcuts: {},
  pending: [],
  attachError: null,
  setAttachError: (attachError) => {
    clearTimeout(attachErrorTimer)
    set({ attachError })
    if (attachError) attachErrorTimer = setTimeout(() => set({ attachError: null }), 5000)
  },
  apply: (event) =>
    set((state) => ({
      ...applyAssistEvent(state, event),
      ...(event.type === 'reset' ? { detected: null } : {})
    })),
  setAutoAnswer: (on) => {
    set({ autoAnswer: on })
    void bridge()
      .invoke('settings:update', { autoAnswer: on })
      .catch(() => set({ autoAnswer: !on }))
  },
  view: (index) => set({ viewIndex: index }),
  step: (delta) => {
    const { entries } = get()
    if (entries.length === 0) return
    const next = Math.min(entries.length - 1, Math.max(0, currentIndex(get()) + delta))
    set({ viewIndex: next === entries.length - 1 ? null : next })
  },
  subscribe: () => {
    const offs = [
      bridge()
        .stream('assist')
        .onMessage((event) => get().apply(event)),
      bridge().on('assist:questionDetected', (detected) => set({ detected })),
      bridge().on('settings:changed', (settings) => set(fromSettings(settings))),
      bridge().on('shortcuts:changed', (state) => set({ quickShortcuts: shortcutLabels(state) })),
      bridge().on('attachments:changed', (pending) => set({ pending }))
    ]
    void bridge()
      .invoke('attachments:list')
      .then((pending) => set({ pending }))
      .catch(() => {})
    void bridge()
      .invoke('settings:get')
      .then((settings) => set(fromSettings(settings)))
      .catch(() => {})
    void bridge()
      .invoke('shortcuts:get')
      .then((state) => set({ quickShortcuts: shortcutLabels(state) }))
      .catch(() => {})
    void bridge()
      .invoke('assist:getHistory')
      .then((entries) => set({ entries, viewIndex: null }))
      .catch(() => {})
    return () => offs.forEach((off) => off())
  }
}))
