import type { TermChip } from '@shared/terms'

/** Terms from Them's speech first (most recent first), then terms in the answer on screen. */
export function mergeTerms(
  chips: readonly TermChip[],
  answerTerms: readonly string[],
  max = 10
): { term: string; context?: string | undefined; fromAnswer: boolean }[] {
  const seen = new Set<string>()
  const out: { term: string; context?: string | undefined; fromAnswer: boolean }[] = []
  for (const c of chips) {
    if (seen.has(c.term.toLowerCase())) continue
    seen.add(c.term.toLowerCase())
    out.push({ term: c.term, context: c.context, fromAnswer: false })
  }
  for (const t of answerTerms) {
    if (seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase())
    out.push({ term: t, fromAnswer: true })
  }
  return out.slice(0, max)
}
