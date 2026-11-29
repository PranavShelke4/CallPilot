import type { TranscriptSegment } from '@shared/transcript'

/** Number of lines shown in compact mode. */
export const COMPACT_LINES = 6

export interface TextPart {
  text: string
  match: boolean
}

/** Splits `text` around case-insensitive matches of `query`, for highlighting. */
export function splitMatches(text: string, query: string): TextPart[] {
  const q = query.trim()
  if (!q) return [{ text, match: false }]
  const parts: TextPart[] = []
  const lower = text.toLowerCase()
  const needle = q.toLowerCase()
  let from = 0
  let at = lower.indexOf(needle)
  while (at !== -1) {
    if (at > from) parts.push({ text: text.slice(from, at), match: false })
    parts.push({ text: text.slice(at, at + needle.length), match: true })
    from = at + needle.length
    at = lower.indexOf(needle, from)
  }
  if (from < text.length) parts.push({ text: text.slice(from), match: false })
  return parts
}

/** Ids of segments containing `query` (speaker labels included), oldest first. */
export function findMatches(segments: readonly TranscriptSegment[], query: string): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return segments
    .filter((s) => s.text.toLowerCase().includes(q) || (s.speaker === 'them' ? 'them' : 'me') === q)
    .map((s) => s.id)
}

/** Next/previous match index with wrap-around. */
export function stepMatch(current: number, count: number, direction: 1 | -1): number {
  if (count === 0) return -1
  if (current < 0) return direction === 1 ? 0 : count - 1
  return (current + direction + count) % count
}

/** What compact mode shows: the last COMPACT_LINES segments. */
export function compactWindow<T>(items: readonly T[], lines = COMPACT_LINES): T[] {
  return items.slice(-lines)
}
