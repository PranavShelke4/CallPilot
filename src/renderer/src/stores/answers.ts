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
  /** The history (top-level answers), oldest first. */
  entries: AnswerEntry[]
  /** Deeper answers streaming under an answer, by its id (not history entries of their own). */
  children: Record<string, AnswerEntry>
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
  /** Clear (Ctrl+Alt+Backspace): hides the answer until the next one (history is kept). */
  cleared: boolean
  clear: () => void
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

/** Main's history as the store keeps it: top-level answers, and Deeper answers by parent. */
export function splitHistory(
  all: readonly AnswerEntry[]
): Pick<AnswersState, 'entries' | 'children'> {
  const children: Record<string, AnswerEntry> = {}
  for (const e of all) if (e.parentId) children[e.parentId] = e
  return { entries: all.filter((e) => !e.parentId), children }
}

/** The answer on screen. */
export function currentIndex(state: Pick<AnswersState, 'entries' | 'viewIndex'>): number {
  return state.viewIndex ?? state.entries.length - 1
}

type AnswersSlice = Pick<AnswersState, 'entries' | 'children' | 'viewIndex' | 'startedCount'>

/** Applies `update` to the answer `id`, whether it's in the history or a Deeper child. */
function updateAnswer(
  state: AnswersSlice,
  id: string,
  update: (entry: AnswerEntry) => AnswerEntry
): AnswersSlice {
  const parent = Object.keys(state.children).find((p) => state.children[p]!.id === id)
  if (parent !== undefined) {
    return { ...state, children: { ...state.children, [parent]: update(state.children[parent]!) } }
  }
  return { ...state, entries: state.entries.map((e) => (e.id === id ? update(e) : e)) }
}

export function applyAssistEvent(state: AnswersSlice, event: AssistEvent): AnswersSlice {
  switch (event.type) {
    case 'started':
      // A Deeper answer streams under its parent; it doesn't change what's on screen.
      if (event.entry.parentId) {
        return { ...state, children: { ...state.children, [event.entry.parentId]: event.entry } }
      }
      // A new answer always comes into view.
      return {
        // Same limit as the main process, so a long session doesn't keep every answer.
        entries: [...state.entries, event.entry].slice(-ANSWER_HISTORY_LIMIT),
        children: state.children,
        viewIndex: null,
        startedCount: state.startedCount + 1
      }
    case 'delta':
      return updateAnswer(state, event.id, (e) => ({ ...e, text: e.text + event.text }))
    case 'state':
      return updateAnswer(state, event.id, (e) => ({
        ...e,
        state: event.state,
        error: event.error
      }))
    case 'meta': {
      const { id, latencyMs, kind, rating, question } = event
      return updateAnswer(state, id, (e) => ({
        ...e,
        ...(latencyMs !== undefined ? { latencyMs } : {}),
        ...(kind ? { kind } : {}),
        ...(question !== undefined ? { question } : {}),
        ...('rating' in event ? { rating } : {})
      }))
    }
    case 'removed': {
      // A dropped draft: off screen; the answer before it shows again.
      const index = state.entries.findIndex((e) => e.id === event.id)
      if (index === -1) return state
      const entries = state.entries.filter((e) => e.id !== event.id)
      const children = { ...state.children }
      delete children[event.id]
      const viewIndex =
        state.viewIndex === null
          ? null
          : state.viewIndex > index
            ? state.viewIndex - 1
            : Math.min(state.viewIndex, entries.length - 1)
      return { ...state, entries, children, viewIndex: viewIndex === -1 ? null : viewIndex }
    }
    case 'reset':
      return { entries: [], children: {}, viewIndex: null, startedCount: state.startedCount }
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

// Tokens arrive far more often than the screen refreshes: collect them and apply them once per
// animation frame (one store update, one render per frame however many tokens came in).
const pendingDeltas = new Map<string, string>()
let frame: number | ReturnType<typeof setTimeout> | null = null
const nextFrame = (cb: () => void) =>
  typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(cb, 16)
const cancelFrame = (id: number | ReturnType<typeof setTimeout>) =>
  typeof cancelAnimationFrame === 'function' && typeof id === 'number'
    ? cancelAnimationFrame(id)
    : clearTimeout(id)

export const useAnswersStore = create<AnswersState>()((set, get) => ({
  entries: [],
  children: {},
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
  apply: (event) => {
    if (event.type === 'delta') {
      pendingDeltas.set(event.id, (pendingDeltas.get(event.id) ?? '') + event.text)
      frame ??= nextFrame(flushDeltas)
      return
    }
    // Anything else applies after the tokens before it (order is kept).
    flushDeltas()
    set((state) => ({
      ...applyAssistEvent(state, event),
      ...(event.type === 'reset' ? { detected: null } : {}),
      ...(event.type === 'started' || event.type === 'reset' ? { cleared: false } : {})
    }))
  },
  cleared: false,
  clear: () => set({ cleared: true }),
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
    set({ viewIndex: next === entries.length - 1 ? null : next, cleared: false })
  },
  subscribe: () => {
    const offs = [
      bridge()
        .stream('assist')
        .onMessage((event) => get().apply(event)),
      bridge().on('assist:questionDetected', (detected) => set({ detected })),
      bridge().on('settings:changed', (settings) => set(fromSettings(settings))),
      bridge().on('shortcuts:changed', (state) => set({ quickShortcuts: shortcutLabels(state) })),
      bridge().on('attachments:changed', (pending) => set({ pending })),
      // Expand / Deeper shortcuts act on the answer on screen.
      bridge().on('shortcut:action', ({ action }) => {
        if (action !== 'expandAnswer' && action !== 'deeperAnswer') return
        const state = get()
        const entry = state.entries[currentIndex(state)]
        if (!entry) return
        void bridge()
          .invoke('assist:regenerate', {
            id: entry.id,
            adjust: action === 'expandAnswer' ? 'expand' : 'deeper'
          })
          .catch(() => {})
      })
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
      .then((all) => set({ ...splitHistory(all), viewIndex: null }))
      .catch(() => {})
    return () => offs.forEach((off) => off())
  }
}))

/** Applies the tokens collected since the last frame. */
function flushDeltas(): void {
  if (frame !== null) cancelFrame(frame)
  frame = null
  if (pendingDeltas.size === 0) return
  const batch = [...pendingDeltas]
  pendingDeltas.clear()
  useAnswersStore.setState((state) =>
    batch.reduce(
      (s, [id, text]) => ({ ...s, ...applyAssistEvent(s, { type: 'delta', id, text }) }),
      state
    )
  )
}
