/**
 * The live question strip (overlay row 2): Them's current turn as word chips.
 *
 * A turn is one transcript segment from the TurnManager (main), so the strip follows the
 * speech-to-text turn events: a new Them turn replaces the strip, its words grow live (the
 * provider's confirmed words solid, the interim tail in italics), and when the turn ends
 * (endOfTurn: the segment becomes final) the chips flash once and stay until Them speaks again.
 * "Me" speaking doesn't touch the strip.
 */
import type { TranscriptSegment } from '@shared/transcript'

export interface Chip {
  text: string
  /** Still being recognised (shown in italics, dimmed). */
  partial: boolean
}

/** Words per chip. */
export const CHIP_WORDS = 3

type ChipSource = Pick<TranscriptSegment, 'id' | 'text' | 'isFinal' | 'finalWords'>

/** How many of the segment's words are confirmed: all once final, else what the provider confirmed. */
export function confirmedWords(
  segment: Pick<TranscriptSegment, 'text' | 'isFinal' | 'finalWords'>
): number {
  const total = words(segment.text).length
  if (segment.isFinal) return total
  return Math.min(total, segment.finalWords ?? 0)
}

/**
 * The segments' words in order → chips of up to 3 words; confirmed words solid, the interim
 * tail marked partial (a chip never mixes the two). `skip` hides each segment's first words
 * (what was on screen when the user pressed Clear).
 */
export function chipsFor(
  segments: readonly ChipSource[],
  skip: Readonly<Record<string, number>> = {}
): Chip[] {
  const chips: Chip[] = []
  let run: string[] = []
  let runPartial = false
  const flush = () => {
    for (let i = 0; i < run.length; i += CHIP_WORDS) {
      chips.push({ text: run.slice(i, i + CHIP_WORDS).join(' '), partial: runPartial })
    }
    run = []
  }
  for (const segment of segments) {
    const all = words(segment.text)
    const confirmed = confirmedWords(segment)
    for (let i = skip[segment.id] ?? 0; i < all.length; i++) {
      const partial = i >= confirmed
      if (run.length && partial !== runPartial) flush()
      runPartial = partial
      run.push(all[i]!)
    }
  }
  flush()
  return chips
}

export function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean)
}

export interface TurnState {
  /** The segment of Them's current (or last) turn; empty after Clear or reset. */
  ids: string[]
  /** The turn is over (endOfTurn), or the strip was cleared. */
  ended: boolean
  /** Bumped when a turn ends with words in it: the chips flash once. */
  flash: number
  /** Words already cleared, per segment (Clear hides what was on screen, not what follows). */
  skip: Record<string, number>
}

export const initialTurn: TurnState = { ids: [], ended: true, flash: 0, skip: {} }

export type TurnEvent =
  | {
      type: 'segment'
      segment: Pick<TranscriptSegment, 'id' | 'speaker' | 'isFinal' | 'text'>
    }
  /** The transcript so far (overlay opened mid-call): show Them's latest turn, no flash. */
  | {
      type: 'load'
      segments: readonly Pick<TranscriptSegment, 'id' | 'speaker' | 'isFinal' | 'text'>[]
    }
  /** `words`: each visible segment's current word count. */
  | { type: 'clear'; words: Record<string, number> }
  | { type: 'reset' }

export function turnReducer(state: TurnState, event: TurnEvent): TurnState {
  switch (event.type) {
    case 'segment': {
      const { segment } = event
      if (segment.speaker === 'me') return state // the strip is Them's turn only
      // Nothing new since Clear in this segment: keep the strip empty.
      const cleared = state.skip[segment.id]
      if (cleared !== undefined && words(segment.text).length <= cleared) return state
      const current = state.ids[0] === segment.id
      if (!current) {
        // A new Them turn replaces the strip (it may already be over, e.g. a short turn).
        return {
          ...state,
          ids: [segment.id],
          ended: segment.isFinal,
          flash: segment.isFinal ? state.flash + 1 : state.flash
        }
      }
      if (segment.isFinal && !state.ended) {
        return { ...state, ended: true, flash: state.flash + 1 } // endOfTurn
      }
      return state
    }
    case 'load': {
      const last = event.segments.filter((s) => s.speaker === 'them').at(-1)
      if (!last) return state
      return { ...state, ids: [last.id], ended: last.isFinal }
    }
    case 'clear':
      return { ids: [], ended: true, flash: state.flash, skip: { ...state.skip, ...event.words } }
    case 'reset':
      return initialTurn
  }
}
