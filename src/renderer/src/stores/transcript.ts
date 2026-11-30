import { create } from 'zustand'
import type { TranscriptSegment, TranscriptionStatus, TranscriptUpdate } from '@shared/transcript'
import { bridge } from '../lib/bridge'

interface TranscriptState {
  /** Ordered by start time. */
  segments: TranscriptSegment[]
  status: TranscriptionStatus
  apply: (update: TranscriptUpdate) => void
  /** Loads the current transcript and follows updates. Returns an unsubscribe function. */
  subscribe: () => () => void
}

function upsert(segments: TranscriptSegment[], segment: TranscriptSegment): TranscriptSegment[] {
  const index = segments.findIndex((s) => s.id === segment.id)
  if (index >= 0) {
    const next = segments.slice()
    next[index] = segment
    return next
  }
  // New segment: insert by start time (almost always at the end).
  let i = segments.length
  while (i > 0 && segments[i - 1]!.start > segment.start) i--
  return [...segments.slice(0, i), segment, ...segments.slice(i)]
}

export const useTranscriptStore = create<TranscriptState>()((set, get) => ({
  segments: [],
  status: { state: 'off', reason: 'not-listening' },
  apply: (update) => {
    if (update.type === 'reset') set({ segments: [] })
    else if (update.type === 'remove')
      set({ segments: get().segments.filter((s) => s.id !== update.id) })
    else set({ segments: upsert(get().segments, update.segment) })
  },
  subscribe: () => {
    void bridge()
      .invoke('transcript:get')
      .then(({ segments, status }) => set({ segments, status }))
      .catch(() => {})
    const offs = [
      bridge()
        .stream('transcript')
        .onMessage((update) => get().apply(update)),
      bridge().on('transcript:status', (status) => set({ status }))
    ]
    return () => offs.forEach((off) => off())
  }
}))
