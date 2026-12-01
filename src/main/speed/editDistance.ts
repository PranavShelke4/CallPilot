/**
 * Normalised edit distance between two transcripts of the same question (SPEC B5): is the
 * final question "about the same" as the one a draft was started on?
 *
 * Both are normalised (lower case, apostrophes unified, punctuation dropped, whitespace
 * collapsed), so a final transcript that only adds punctuation or capitals counts as identical.
 * The result is the character-level Levenshtein distance divided by the longer length:
 * 0 = identical, 1 = nothing in common.
 */

export function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}'\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Levenshtein distance (insert / delete / substitute = 1), two rows of memory. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  let curr = new Array<number>(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost)
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[b.length]!
}

export function normalizedEditDistance(a: string, b: string): number {
  const x = normalizeQuestion(a)
  const y = normalizeQuestion(b)
  const longest = Math.max(x.length, y.length)
  return longest === 0 ? 0 : editDistance(x, y) / longest
}
