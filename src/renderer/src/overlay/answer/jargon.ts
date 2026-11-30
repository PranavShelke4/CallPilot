/**
 * Jargon chips under an answer: technical terms the user might want explained quickly.
 * Picks code spans, acronyms (API, p95, SLA) and CamelCase/compound terms, most frequent first.
 */
const STOP = new Set(['I', 'A', 'OK', 'AM', 'PM', 'US', 'UK', 'TL', 'DR'])

export function jargonTerms(text: string, max = 6): string[] {
  const counts = new Map<string, number>()
  const add = (term: string, weight = 1) => {
    const t = term.trim()
    if (t.length < 2 || t.length > 32 || STOP.has(t)) return
    counts.set(t, (counts.get(t) ?? 0) + weight)
  }
  const withoutFences = text.replace(/```[\s\S]*?(```|$)/g, ' ')
  for (const m of withoutFences.matchAll(/`([^`\n]{2,32})`/g)) {
    if (!/[(){};=]/.test(m[1]!)) add(m[1]!, 2)
  }
  const plain = withoutFences.replace(/`[^`\n]*`/g, ' ')
  for (const m of plain.matchAll(/\b([A-Z][A-Z0-9]{1,6}s?)\b/g)) add(m[1]!) // API, SLA, HTTP
  for (const m of plain.matchAll(/\b(p\d{2}|[a-z]+\d+[a-z]*)\b/g)) add(m[1]!) // p95, s3, ec2
  for (const m of plain.matchAll(/\b([A-Z][a-z]+(?:[A-Z][a-z0-9]+)+)\b/g)) add(m[1]!) // PostgreSQL, GraphQL
  for (const m of plain.matchAll(/\b([A-Z][a-z]{2,}(?:SQL|DB|QL))\b/g)) add(m[1]!)
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([t]) => t)
}
