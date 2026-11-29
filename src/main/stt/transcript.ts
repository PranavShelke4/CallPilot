/**
 * Merges partial and final results from both speakers into one ordered transcript.
 *
 * Each speaker has at most one open segment: partials update its text, finals are
 * committed to it, and an end-of-utterance closes it (isFinal = true); the next result
 * starts a new segment. Segments are ordered by wall-clock start time, so "Them" and "Me"
 * interleave as they were said.
 *
 * Keeps the full transcript (session record) and builds a rolling window of the most
 * recent ~4,000 tokens for LLM context.
 */
import { randomUUID } from 'node:crypto'
import type { Speaker, TranscriptSegment, TranscriptUpdate } from '@shared/transcript'
import type { SttFinal, SttPartial } from './types'

export const CONTEXT_TOKENS = 4000
const LABEL: Record<Speaker, string> = { them: 'Them', me: 'Me' }

/** Rough token estimate (~4 characters per token for English). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

interface OpenSegment {
  segment: TranscriptSegment
  committed: string
}

const join = (...parts: string[]) => parts.filter(Boolean).join(' ')

export class TranscriptManager {
  private segments: TranscriptSegment[] = []
  private open: Record<Speaker, OpenSegment | null> = { them: null, me: null }
  private sessionStartedAt = Date.now()

  constructor(
    private readonly emit: (update: TranscriptUpdate) => void,
    private readonly newId: () => string = randomUUID
  ) {}

  private insert(segment: TranscriptSegment): void {
    // Usually appends; walk back only as far as needed to keep start order.
    let i = this.segments.length
    while (i > 0 && this.segments[i - 1]!.start > segment.start) i--
    this.segments.splice(i, 0, segment)
  }

  private ensureOpen(speaker: Speaker, start: number, end: number): OpenSegment {
    let current = this.open[speaker]
    if (!current) {
      const segment: TranscriptSegment = {
        id: this.newId(),
        speaker,
        text: '',
        start,
        end,
        isFinal: false
      }
      current = { segment, committed: '' }
      this.open[speaker] = current
      this.insert(segment)
    }
    return current
  }

  private publish(segment: TranscriptSegment): void {
    this.emit({ type: 'upsert', segment: { ...segment } })
  }

  handlePartial(speaker: Speaker, partial: SttPartial): void {
    if (!partial.text) return
    const current = this.ensureOpen(speaker, partial.start, partial.end)
    current.segment.text = join(current.committed, partial.text)
    current.segment.end = Math.max(current.segment.end, partial.end)
    this.publish(current.segment)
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
    else this.publish(current.segment)
  }

  /** Finishes the speaker's open segment (end of utterance or capture stopped). */
  close(speaker: Speaker): void {
    const current = this.open[speaker]
    if (!current) return
    this.open[speaker] = null
    if (!current.committed) {
      // Only partials that never became final: drop the segment.
      this.segments = this.segments.filter((s) => s !== current.segment)
      this.emit({ type: 'remove', id: current.segment.id })
      return
    }
    current.segment.text = current.committed
    current.segment.isFinal = true
    this.publish(current.segment)
  }

  closeAll(): void {
    this.close('them')
    this.close('me')
  }

  reset(sessionId: string): void {
    this.segments = []
    this.open = { them: null, me: null }
    this.sessionStartedAt = Date.now()
    this.emit({ type: 'reset', sessionId })
  }

  /** The full transcript for the session record, in order. */
  getSegments(): TranscriptSegment[] {
    return this.segments.filter((s) => s.text).map((s) => ({ ...s }))
  }

  getSessionRecord(): { startedAt: number; segments: TranscriptSegment[] } {
    return { startedAt: this.sessionStartedAt, segments: this.getSegments() }
  }

  /**
   * The most recent transcript that fits in `maxTokens`, oldest first, one line per
   * segment ("Them: ..." / "Me: ..."). Includes in-progress text.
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
          // A single huge segment: keep its most recent part.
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
