/**
 * Pure helpers for document retrieval: chunking, cosine similarity / top-k, and keyword
 * extraction for the speech-to-text vocabulary. Tokens are approximated at 4 characters.
 */

export const CHUNK_TOKENS = 500
export const CHUNK_OVERLAP_TOKENS = 75
export const TOP_K = 4

const charsFor = (tokens: number) => tokens * 4

/** Pieces no longer than `max` characters: paragraphs, then sentences, then hard cuts. */
function pieces(text: string, max: number): string[] {
  const out: string[] = []
  for (const paragraph of text.split(/\n\s*\n/)) {
    const p = paragraph.trim()
    if (!p) continue
    if (p.length <= max) {
      out.push(p)
      continue
    }
    for (const sentence of p.match(/[^.!?\n]+[.!?]*\s*/g) ?? [p]) {
      const s = sentence.trim()
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max))
    }
  }
  return out
}

/**
 * Splits text into ~`targetTokens` chunks that end on paragraph/sentence boundaries where
 * possible, each starting with the last ~`overlapTokens` of the previous one.
 */
export function chunkText(
  text: string,
  targetTokens = CHUNK_TOKENS,
  overlapTokens = CHUNK_OVERLAP_TOKENS
): string[] {
  const max = charsFor(targetTokens)
  const overlap = charsFor(overlapTokens)
  const chunks: string[] = []
  let current = ''
  for (const piece of pieces(text, max)) {
    if (current && current.length + piece.length + 2 > max) {
      chunks.push(current)
      // Carry the tail of the previous chunk (from a word boundary) for context.
      const tail = current.slice(-overlap)
      const cut = tail.indexOf(' ')
      current = (cut > 0 ? tail.slice(cut + 1) : tail).trim()
    }
    current = current ? `${current}\n\n${piece}` : piece
  }
  if (current.trim()) chunks.push(current)
  return chunks
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0
  let na = 0
  let nb = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a[i]!
    const y = b[i]!
    dot += x * y
    na += x * x
    nb += y * y
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/** The `k` items most similar to the query (highest first), above `minScore`. */
export function topK<T extends { embedding: ArrayLike<number> }>(
  query: ArrayLike<number>,
  items: readonly T[],
  k = TOP_K,
  minScore = 0.2
): { item: T; score: number }[] {
  return items
    .map((item) => ({ item, score: cosine(query, item.embedding) }))
    .filter((r) => r.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
}

const STOP = new Set(
  'the a an and or of to in on for with at by from as is are was were be been this that these those it its we our you your they their he she his her i me my not no yes but if then so than about into over under after before during via per vs etc inc ltd llc co corp also more most such each other any all can will may using use used based new'.split(
    ' '
  )
)
const GENERIC = new Set(
  'Experience Education Skills Summary Projects Project Responsibilities Requirements Overview Introduction Contact Email Phone Page Section Table Figure January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday The This That These Our We You I'.split(
    ' '
  )
)

/**
 * Names and terms worth teaching the speech-to-text: multi-word capitalised names (company,
 * product), CamelCase and acronyms (technical terms), ranked by how often they appear.
 */
export function extractKeywords(texts: readonly string[], max = 40): string[] {
  const counts = new Map<string, number>()
  const add = (term: string) => {
    const t = term.trim().replace(/[.,;:]+$/, '')
    if (t.length < 2 || t.length > 40 || GENERIC.has(t) || STOP.has(t.toLowerCase())) return
    counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  for (const text of texts) {
    // Multi-word capitalised phrases ("Acme Payments", "Google Cloud").
    for (const m of text.matchAll(/\b([A-Z][a-z0-9]+(?:[ -][A-Z][a-z0-9]+){1,3})\b/g)) add(m[1]!)
    // CamelCase / inner capitals ("PostgreSQL", "TypeScript", "gRPC") and acronyms ("AWS", "SDK").
    for (const m of text.matchAll(/\b([A-Za-z]*[a-z][A-Z][A-Za-z0-9]*|[A-Z]{2,6}[0-9]?s?)\b/g))
      add(m[1]!)
    // Tech terms with digits or dots ("Node.js", "S3", "K8s", "Next.js").
    for (const m of text.matchAll(/\b([A-Za-z]+(?:\.js|\.NET|[0-9]+[a-z]?))\b/g)) add(m[1]!)
    // Single capitalised words mid-sentence (likely names), counted lower.
    for (const m of text.matchAll(/(?<=[a-z,] )([A-Z][a-z]{2,})\b/g)) add(m[1]!)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([term]) => term)
}
