/**
 * What an Assist sends from the transcript: the last ~60 s of conversation and the question
 * being asked (if one can be spotted). Pure functions, so they're easy to test.
 */
import type { TranscriptSegment } from '@shared/transcript'

const LABEL = { them: 'Them', me: 'Me' } as const

/**
 * Segments that ended within the last `windowMs`. If fewer than `minSegments` qualify (e.g.
 * after a pause), the most recent `minSegments` are used instead so the answer has context.
 */
export function recentSegments(
  segments: readonly TranscriptSegment[],
  now: number,
  windowMs: number,
  minSegments = 4
): TranscriptSegment[] {
  const spoken = segments.filter((s) => s.text.trim())
  const cutoff = now - windowMs
  const firstRecent = spoken.findIndex((s) => s.end >= cutoff)
  const recent = firstRecent === -1 ? [] : spoken.slice(firstRecent)
  return recent.length >= minSegments ? recent : spoken.slice(-minSegments)
}

/** "Them: …" / "Me: …" lines, oldest first. */
export function formatTranscript(segments: readonly TranscriptSegment[]): string {
  return segments.map((s) => `${LABEL[s.speaker]}: ${s.text.trim()}`).join('\n')
}

const QUESTION_START =
  /^(what|what's|whats|how|why|when|where|who|whom|whose|which|can|could|would|will|should|shall|do|does|did|is|are|was|were|have|has|had|may|might|tell me|walk me|talk me|take me|describe|explain|share|give me|help me|let's say|imagine|suppose)\b/i

/** Sentences of a segment (keeping their end punctuation). */
function sentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]*/g) ?? []).map((s) => s.trim()).filter(Boolean)
}

function looksLikeQuestion(sentence: string): boolean {
  return sentence.endsWith('?') || QUESTION_START.test(sentence)
}

/**
 * The latest question from "Them": the newest Them segment containing a sentence that ends
 * with "?" or opens like a question/request ("How would you…", "Tell me about…"). Returns
 * that sentence and any that follow it in the segment, or null if none is found.
 */
export function detectQuestion(segments: readonly TranscriptSegment[]): string | null {
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]!
    if (segment.speaker !== 'them') continue
    const parts = sentences(segment.text)
    for (let j = parts.length - 1; j >= 0; j--) {
      // Prefer a sentence ending with "?"; otherwise accept a question-like opening.
      if (parts[j]!.endsWith('?')) return parts.slice(j).join(' ')
    }
    const start = parts.findIndex(looksLikeQuestion)
    if (start !== -1) return parts.slice(start).join(' ')
  }
  return null
}
