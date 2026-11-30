/** Settings search: split a query into words and match them. */
/** Search words of a query (lower case). */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/** True when every word is in `haystack`. */
export function matches(haystack: string, words: string[]): boolean {
  const h = haystack.toLowerCase()
  return words.every((w) => h.includes(w))
}
