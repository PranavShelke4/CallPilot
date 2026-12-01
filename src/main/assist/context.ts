/**
 * What an Assist sends from the transcript: the last ~60 s of conversation and the question
 * being asked (if one can be spotted). Pure functions, so they're easy to test.
 */
import type { TranscriptSegment } from '@shared/transcript'
import { classifyStage1, classifyUtterance } from './classifier'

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

/** Tokens of transcript sent with a whole-session action (Recap, custom actions). */
export const SESSION_CONTEXT_TOKENS = 12_000

/** The whole session as lines, keeping the most recent ~`maxTokens` (whole lines only). */
export function sessionTranscript(
  segments: readonly TranscriptSegment[],
  maxTokens = SESSION_CONTEXT_TOKENS
): string {
  const lines = segments
    .filter((s) => s.text.trim())
    .map((s) => `${LABEL[s.speaker]}: ${s.text.trim()}`)
  const kept: string[] = []
  let chars = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (kept.length && (chars + line.length + 1) / 4 > maxTokens) break
    kept.push(line)
    chars += line.length + 1
  }
  return kept.reverse().join('\n')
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

/** Them's latest turn: their last run of segments (Me may have started answering since). */
export function latestThemTurn(segments: readonly TranscriptSegment[]): TranscriptSegment[] {
  const spoken = segments.filter((s) => s.text.trim())
  let end = spoken.length - 1
  while (end >= 0 && spoken[end]!.speaker !== 'them') end--
  if (end < 0) return []
  let start = end
  while (start > 0 && spoken[start - 1]!.speaker === 'them') start--
  return spoken.slice(start, end + 1)
}

/**
 * Ctrl+Enter's question: the one in Them's latest turn. The question detector's, when it
 * judged that turn (it may have used the LLM check); else stage 1 on the whole turn. Null when
 * the turn has no clear question: the answer then works from the last ~60 s of conversation.
 */
export function assistQuestion(
  segments: readonly TranscriptSegment[],
  detected: { question: string; detectedAt: number } | null,
  language = 'en'
): string | null {
  const turn = latestThemTurn(segments)
  if (!turn.length) return null
  if (detected && detected.detectedAt >= turn[0]!.start) return detected.question
  const result = classifyStage1(turn.map((s) => s.text.trim()).join(' '), { language })
  return result.isQuestion && result.type !== 'smalltalk' ? result.cleanedQuestion : null
}

/** Turns in an answer's context (SPEC: "last ~6 turns"). */
export const CONTEXT_TURNS = 6
/** "Already said" points kept, and their length. */
export const ALREADY_SAID_POINTS = 8
const POINT_CHARS = 160

/** The last `count` turns that have text, oldest first. */
export function lastTurns(
  segments: readonly TranscriptSegment[],
  count = CONTEXT_TURNS
): TranscriptSegment[] {
  return segments.filter((s) => s.text.trim()).slice(-count)
}

/**
 * Points the user already made: their own (Me) sentences from before the recent turns, so an
 * answer to a follow-up builds on them instead of repeating them. Short acknowledgements are
 * skipped; repeats are kept once; the most recent ALREADY_SAID_POINTS are kept.
 */
export function alreadySaidPoints(
  segments: readonly TranscriptSegment[],
  recentTurns = CONTEXT_TURNS
): string[] {
  const spoken = segments.filter((s) => s.text.trim())
  const earlier = spoken.slice(0, Math.max(0, spoken.length - recentTurns))
  const points: string[] = []
  const seen = new Set<string>()
  for (const segment of earlier) {
    if (segment.speaker !== 'me') continue
    for (const sentence of segment.text.split(/(?<=[.!?])\s+/)) {
      const text = sentence.trim()
      if (text.split(/\s+/).length < 4) continue // "Sure.", "Yes, exactly."
      const key = text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ')
      if (seen.has(key)) continue
      seen.add(key)
      points.push(text.length > POINT_CHARS ? `${text.slice(0, POINT_CHARS - 1)}…` : text)
    }
  }
  return points.slice(-ALREADY_SAID_POINTS)
}
