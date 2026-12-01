/** Coding mode: detecting coding / system design questions, and the preferred language. */

export const CODING_LANGUAGES = ['python', 'typescript', 'java', 'cpp', 'go', 'csharp'] as const
export type CodingLanguage = (typeof CODING_LANGUAGES)[number]

export const CODING_LANGUAGE_LABELS: Record<CodingLanguage, string> = {
  python: 'Python',
  typescript: 'JavaScript / TypeScript',
  java: 'Java',
  cpp: 'C++',
  go: 'Go',
  csharp: 'C#'
}

/** Code fence tag per language. */
export const CODING_LANGUAGE_FENCE: Record<CodingLanguage, string> = {
  python: 'python',
  typescript: 'typescript',
  java: 'java',
  cpp: 'cpp',
  go: 'go',
  csharp: 'csharp'
}

/** coding: an algorithm/code question · system-design · auto: decide from a screenshot. */
export type CodingKind = 'coding' | 'system-design' | 'auto'

const SYSTEM_DESIGN = [
  /\bsystem design\b/,
  /\bdesign (a|an|the)\b.{0,40}\b(system|service|platform|app|application|backend|api|architecture|feed|chat|cache|shortener|limiter|queue|storage|search|notification|payment|layer)s?\b/,
  /\bdesign (twitter|instagram|whatsapp|uber|netflix|youtube|dropbox|google drive|a url shortener|tinyurl|a rate limiter|a chat app)\b/,
  /\b(architect|architecture) (for|of)\b/,
  /\barchitect (a|an|the)\b/,
  /\bdesign kar(o|en|enge|oge|na|iye)\b/,
  /\b(scale|scaling) (this|it|the system|to (millions|billions))\b/,
  /\b(load balanc|sharding|replication|consistent hashing|cap theorem|high availability|distributed (system|cache|queue|lock))/,
  /\bmillions? of (users|requests)\b/
]

/** One of these alone means a coding question. */
const CODING_STRONG = [
  /\b(time|space) complexity\b|\bbig[- ]o\b|\bo\((1|n|log n|n log n|n\^?2|n²)\)/,
  /\b(implement|write|code)\b.{0,30}\b(function|method|class|algorithm|program|solution|query)\b/,
  /\b(dynamic programming|memoi[sz]ation|backtracking|binary search|two pointers?|sliding window|topological sort|breadth[- ]first|depth[- ]first)\b/,
  /\b(sql query|write a query|select\b.+\bfrom\b|group by|left join|inner join)\b/,
  /\bleetcode\b|\bpalindrome|\banagram|\bfibonacci\b|\btwo sum\b|\breverse (a|the) (string|list|linked list)\b|\blru cache\b/,
  /\bgiven (an?|two|the) (array|list|string|integer|number|tree|graph|matrix|linked list)/,
  /\boptimi[sz]e (the|this|that|my|your) (function|code|solution|algorithm|query|loop)\b/,
  /\b(linked list|binary tree|binary search tree|hash ?map|hash ?table|trie|min[- ]heap|max[- ]heap|priority queue)\b/
]

/** Common words that only count together (or with a coding verb): "the graph shows…" isn't code. */
const CODING_WEAK =
  /\b(array|arrays|string|strings|substring|subarray|tree|trees|graph|graphs|matrix|grid|heap|stack|queue|recursion|recursive|iterative|algorithm|function|integer|integers|sorted|node|nodes|bfs|dfs)\b/g
const CODING_VERB =
  /\b(implement|write|return|find|reverse|merge|sort|traverse|search|count|remove|insert|detect|compute)\b/
/**
 * Whether a question is a coding or system design question (keywords; system design wins
 * when both match, e.g. "design a rate limiter and implement it"). Null for anything else.
 */
export function detectCodingKind(text: string): Exclude<CodingKind, 'auto'> | null {
  const t = text.toLowerCase()
  if (SYSTEM_DESIGN.some((re) => re.test(t))) return 'system-design'
  if (CODING_STRONG.some((re) => re.test(t))) return 'coding'
  const weak = new Set(t.match(CODING_WEAK) ?? []).size
  if (weak >= 2 || (weak === 1 && CODING_VERB.test(t))) return 'coding'
  return null
}
