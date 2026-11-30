/**
 * The live question strip (overlay row 2): which words belong to Them's current turn, and how
 * they're grouped into chips.
 */
import type { TranscriptSegment } from '@shared/transcript'

export interface Chip {
  text: string
  /** Still being recognised (shown in italics, dimmed). */
  partial: boolean
}

/** Words per chip. */
export const CHIP_WORDS = 3

/**
 * Them's segments in order → chips of ~3 words, final words first, then the partial tail.
 * `skip` hides each segment's first words (what was on screen when the user pressed Clear).
 */
export function chipsFor(
  segments: readonly Pick<TranscriptSegment, 'id' | 'text' | 'isFinal'>[],
  skip: Readonly<Record<string, number>> = {}
): Chip[] {
  const chips: Chip[] = []
  const add = (words: string[], partial: boolean) => {
    for (let i = 0; i < words.length; i += CHIP_WORDS) {
      chips.push({ text: words.slice(i, i + CHIP_WORDS).join(' '), partial })
    }
  }
  const visible = (s: Pick<TranscriptSegment, 'id' | 'text'>) =>
    words(s.text).slice(skip[s.id] ?? 0)
  const finals = segments.filter((s) => s.isFinal).flatMap(visible)
  const partials = segments.filter((s) => !s.isFinal).flatMap(visible)
  add(finals, false)
  add(partials, true)
  return chips
}

export function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean)
}

/** A turn ends this long after Them's last words when nothing new arrives. */
export const TURN_END_SILENCE_MS = 2500

export interface TurnState {
  /** Segment ids in the current (or last) turn. */
  ids: string[]
  /** The turn is over (question captured, Me spoke, silence, or cleared). */
  ended: boolean
  /** Bumped when a turn ends with words in it: the chips flash once. */
  flash: number
  /** Words already cleared, per segment (Clear hides what was on screen, not what follows). */
  skip: Record<string, number>
}

export const initialTurn: TurnState = { ids: [], ended: true, flash: 0, skip: {} }

export type TurnEvent =
  | { type: 'segment'; segment: Pick<TranscriptSegment, 'id' | 'speaker' | 'isFinal' | 'text'> }
  | { type: 'end' }
  /** `words`: each visible segment's current word count. */
  | { type: 'clear'; words: Record<string, number> }
  | { type: 'reset' }

export function turnReducer(state: TurnState, event: TurnEvent): TurnState {
  switch (event.type) {
    case 'segment': {
      const { segment } = event
      if (segment.speaker === 'me') {
        // Me answering ends Them's turn.
        return segment.isFinal ? endTurn(state) : state
      }
      // Nothing new since Clear in this segment: keep the strip empty.
      const cleared = state.skip[segment.id]
      if (cleared !== undefined && words(segment.text).length <= cleared) return state
      if (state.ended) return { ...state, ids: [segment.id], ended: false }
      if (state.ids.includes(segment.id)) return state
      return { ...state, ids: [...state.ids, segment.id] }
    }
    case 'end':
      return endTurn(state)
    case 'clear':
      return { ids: [], ended: true, flash: state.flash, skip: { ...state.skip, ...event.words } }
    case 'reset':
      return initialTurn
  }
}

function endTurn(state: TurnState): TurnState {
  if (state.ended) return state
  return { ...state, ended: true, flash: state.ids.length ? state.flash + 1 : state.flash }
}
