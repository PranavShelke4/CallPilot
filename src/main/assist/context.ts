/**
 * What an Assist sends from the transcript: the last ~60 s of conversation and the question
 * being asked (if one can be spotted). Pure functions, so they're easy to test.
 */
import type { TranscriptSegment } from '@shared/transcript'
import { classifyUtterance } from './questionDetector'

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

/**
 * The latest question from "Them" in these segments, judged per segment with the question
 * detector's stage 1 rules (no LLM). Used when Assist runs before the detector has
 * reported anything. Returns the cleaned question, or null.
 */
export function detectQuestion(
  segments: readonly TranscriptSegment[],
  language = 'en'
): string | null {
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]!
    if (segment.speaker !== 'them') continue
    const result = classifyUtterance(segment.text, language, { ignoreSmallTalk: true })
    if (result.verdict === 'question') return result.text
  }
  return null
}
