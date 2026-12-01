import type { AnswerState } from '@shared/assist'

/** Characters that count as a first line when the answer has no line break yet. */
export const FIRST_LINE_CHARS = 80

/**
 * Whether the answer's first line is on screen (latency_json first_line_rendered): it has a
 * line break, or enough text for a line, or it finished (a short answer is one line).
 */
export function firstLineReady(text: string, state: AnswerState): boolean {
  const trimmed = text.trimStart()
  if (!trimmed) return false
  if (trimmed.includes('\n') || trimmed.length >= FIRST_LINE_CHARS) return true
  return state !== 'thinking' && state !== 'streaming'
}
