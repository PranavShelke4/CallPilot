/**
 * TurnManager: merges speech-to-text results from both speakers into one ordered transcript
 * of turns, [{turnIndex, speaker, text, start, end, final}], streamed to the overlay (row 2
 * and the transcript tab) as segment upserts.
 *
 * Each speaker has at most one open turn: partials update its text, finals are committed to
 * it, and an end-of-utterance closes it (final = true); the next result opens a new turn.
 * Turns are ordered by wall-clock start, so "Them" and "Me" interleave as they were said, and
 * numbered (turnIndex) in the order they opened, across both speakers.
 *
 * Providers with model-based turn detection (Deepgram Flux) also report the turn lifecycle:
 * start, eager end (a likely end: draft now), resumed (cancel the draft) and end. The end
 * records speech_end (the last word's end) and eot_received (when the end-of-turn arrived).
 * Other providers end a turn on end-of-utterance, which is reported as 'end' as well, so
 * listeners see one model.
 *
 * Keeps the full transcript (session record), a rolling window of the last CONTEXT_TURNS
 * turns for the LLM, and the most recent ~4,000 tokens as text.
 */
import { randomUUID } from 'node:crypto'
import type {
  Speaker,
  TranscriptSegment,
  TranscriptUpdate,
  Turn,
  TurnEvent
} from '@shared/transcript'
import type { SttEagerEndOfTurn, SttEndOfTurn, SttFinal, SttPartial, SttTurnStart } from './types'

export const CONTEXT_TOKENS = 4000
/** Turns in the rolling LLM context window. */
export const CONTEXT_TURNS = 6
const LABEL: Record<Speaker, string> = { them: 'Them', me: 'Me' }

/** Rough token estimate (~4 characters per token for English). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

interface OpenTurn {
  segment: TranscriptSegment
  committed: string
}

const join = (...parts: string[]) => parts.filter(Boolean).join(' ')
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length

export function toTurn(segment: TranscriptSegment): Turn {
  return {
    turnIndex: segment.turnIndex ?? 0,
    speaker: segment.speaker,
    text: segment.text,
    start: segment.start,
    end: segment.end,
    final: segment.isFinal
  }
}

export class TurnManager {
  private segments: TranscriptSegment[] = []
  private open: Record<Speaker, OpenTurn | null> = { them: null, me: null }
  private sessionStartedAt = Date.now()
  private nextTurnIndex = 0
  private readonly turnListeners = new Set<(event: TurnEvent) => void>()

  constructor(
    private readonly emit: (update: TranscriptUpdate) => void,
    private readonly newId: () => string = randomUUID
  ) {}

  /** Turn lifecycle events (both speakers). Returns an unsubscribe function. */
  onTurn(listener: (event: TurnEvent) => void): () => void {
    this.turnListeners.add(listener)
    return () => this.turnListeners.delete(listener)
  }

  private emitTurn(event: TurnEvent): void {
    for (const listener of this.turnListeners) listener(event)
  }

  private insert(segment: TranscriptSegment): void {
    // Usually appends; walk back only as far as needed to keep start order.
    let i = this.segments.length
    while (i > 0 && this.segments[i - 1]!.start > segment.start) i--
    this.segments.splice(i, 0, segment)
  }

  private ensureOpen(speaker: Speaker, start: number, end: number): OpenTurn {
    let current = this.open[speaker]
    if (!current) {
      const segment: TranscriptSegment = {
        id: this.newId(),
        speaker,
        text: '',
        start,
        end,
        isFinal: false,
        turnIndex: this.nextTurnIndex++
      }
      current = { segment, committed: '' }
      this.open[speaker] = current
      this.insert(segment)
    }
    return current
  }

  private publish(segment: TranscriptSegment, committed: string): void {
    this.emit({ type: 'upsert', segment: { ...segment, finalWords: wordCount(committed) } })
  }

  handlePartial(speaker: Speaker, partial: SttPartial): void {
    if (!partial.text) return
    const current = this.ensureOpen(speaker, partial.start, partial.end)
    current.segment.text = join(current.committed, partial.text)
    current.segment.end = Math.max(current.segment.end, partial.end)
    this.publish(current.segment, current.committed)
  }

  handleFinal(speaker: Speaker, final: SttFinal): void {
    const current = final.text
      ? this.ensureOpen(speaker, final.start, final.end)
      : this.open[speaker]
    if (!current) return // an end-of-utterance with nothing open
    if (final.text) {
      current.committed = join(current.committed, final.text)
      current.segment.end = Math.max(current.segment.end, final.end)
    }
    current.segment.text = current.committed
    if (final.endOfUtterance) this.close(speaker)
    else this.publish(current.segment, current.committed)
  }

  // --- turn detection (Flux) --------------------------------------------------------------

  handleStartOfTurn(speaker: Speaker, event: SttTurnStart): void {
    const current = this.ensureOpen(speaker, event.start, event.start)
    this.emitTurn({ type: 'start', speaker, turnIndex: current.segment.turnIndex ?? 0 })
  }

  handleEagerEndOfTurn(speaker: Speaker, event: SttEagerEndOfTurn): void {
    if (!event.transcript) return
    const current = this.ensureOpen(speaker, event.start, event.speechEnd)
    this.emitTurn({
      type: 'eager',
      speaker,
      turnIndex: current.segment.turnIndex ?? 0,
      text: event.transcript,
      speechEndAt: event.speechEnd
    })
  }

  handleTurnResumed(speaker: Speaker): void {
    const current = this.open[speaker]
    if (!current) return
    this.emitTurn({ type: 'resumed', speaker, turnIndex: current.segment.turnIndex ?? 0 })
  }

  /** Marks speech_end / eot_received on the open turn; the provider's final then closes it. */
  handleEndOfTurn(speaker: Speaker, event: SttEndOfTurn): void {
    const current = event.transcript
      ? this.ensureOpen(speaker, event.start, event.speechEnd)
      : this.open[speaker]
    if (!current) return
    current.segment.speechEndAt = event.speechEnd
    current.segment.eotReceivedAt = event.eotReceivedAt
    current.segment.end = Math.max(current.segment.end, event.speechEnd)
  }

  /** Finishes the speaker's open turn (end of turn/utterance, or capture stopped). */
  close(speaker: Speaker): void {
    const current = this.open[speaker]
    if (!current) return
    this.open[speaker] = null
    if (!current.committed) {
      // Only partials that never became final: drop the turn.
      this.segments = this.segments.filter((s) => s !== current.segment)
      this.emit({ type: 'remove', id: current.segment.id })
      return
    }
    const segment = current.segment
    segment.text = current.committed
    segment.isFinal = true
    this.publish(segment, current.committed)
    this.emitTurn({
      type: 'end',
      speaker,
      turnIndex: segment.turnIndex ?? 0,
      text: segment.text,
      start: segment.start,
      end: segment.end,
      speechEndAt: segment.speechEndAt ?? null,
      eotReceivedAt: segment.eotReceivedAt ?? null
    })
  }

  closeAll(): void {
    this.close('them')
    this.close('me')
  }

  reset(sessionId: string): void {
    this.segments = []
    this.open = { them: null, me: null }
    this.sessionStartedAt = Date.now()
    this.nextTurnIndex = 0
    this.emit({ type: 'reset', sessionId })
  }

  /** The full transcript for the session record, in order. */
  getSegments(): TranscriptSegment[] {
    return this.segments.filter((s) => s.text).map((s) => ({ ...s }))
  }

  /** The ordered transcript as turns. */
  getTurns(): Turn[] {
    return this.segments.filter((s) => s.text).map(toTurn)
  }

  /** The rolling LLM context window: the last `count` turns (open ones included), in order. */
  getRecentTurns(count = CONTEXT_TURNS): Turn[] {
    return this.getTurns().slice(-count)
  }

  getSessionRecord(): { startedAt: number; segments: TranscriptSegment[] } {
    return { startedAt: this.sessionStartedAt, segments: this.getSegments() }
  }

  /**
   * The most recent transcript that fits in `maxTokens`, oldest first, one line per
   * turn ("Them: ..." / "Me: ..."). Includes in-progress text.
   */
  getContext(maxTokens = CONTEXT_TOKENS): string {
    const lines: string[] = []
    let chars = 0 // of the joined result, newlines included
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const segment = this.segments[i]!
      if (!segment.text) continue
      const line = `${LABEL[segment.speaker]}: ${segment.text}`
      const next = chars + line.length + (lines.length ? 1 : 0)
      if (Math.ceil(next / 4) > maxTokens) {
        if (lines.length === 0) {
          // A single huge turn: keep its most recent part.
          const prefix = `${LABEL[segment.speaker]}: …`
          const room = Math.max(0, maxTokens * 4 - prefix.length)
          lines.push(prefix + segment.text.slice(-room))
        }
        break
      }
      lines.push(line)
      chars = next
    }
    return lines.reverse().join('\n')
  }
}

/** The previous name, kept for existing imports and tests. */
export { TurnManager as TranscriptManager }
