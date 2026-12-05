/**
 * Speaking coach: from the Me / Them transcript, the user's talk-time share, speaking pace,
 * filler words per minute and long pauses after questions; shown as a thin strip at the bottom
 * of the panel ("You 62% · 168 wpm · 3 fillers/min") with an occasional gentle nudge.
 *
 * Pure functions over transcript segments (the overlay recomputes once a second).
 */
import type { SessionMode } from './answers'
import type { TranscriptSegment } from './transcript'

/** Pace and fillers use the user's speech in this recent window. */
export const RECENT_WINDOW_MS = 2 * 60 * 1000
/** A reply starting this long after Them's question is a long pause. */
export const LONG_PAUSE_MS = 4000
/** A reply starting sooner than this (or over the end of the question) didn't pause. */
export const QUICK_START_MS = 300
/** Pace and fillers show once the user has spoken this much in the window. */
export const MIN_SPEECH_MS = 15_000

export interface SpeechStats {
  /** The user's share of the speaking time this session (0–1); null before anyone spoke. */
  talkShare: number | null
  meMs: number
  themMs: number
  /** Words per minute of the user's speech in the recent window; null with too little speech. */
  wpm: number | null
  /** Fillers per minute of the user's speech in the recent window. */
  fillersPerMin: number | null
  /** Which fillers, in the recent window. */
  fillers: Record<string, number>
  /** Replies that started LONG_PAUSE_MS+ after a question (this session). */
  longPauses: number
  /** Replies that started within QUICK_START_MS of a question (or over it). */
  quickStarts: number
  /** The latest reply to a question: how long after the question it started (ms, ≥ 0 or negative for overlap). */
  lastReplyGapMs: number | null
  /** Them asked a question and the user hasn't started: how long ago it ended. */
  waitingMs: number | null
}

const WORD = /[\p{L}\p{N}'’]+/gu

export function countWords(text: string): number {
  return text.match(WORD)?.length ?? 0
}

/**
 * Filler words in `text`: um / uh (and umm, uhh, erm, er, hmm), basically, actually, and
 * "like" when it's used as a filler (set off by punctuation, after "so / and / but / was /
 * were", or before um / uh), not "I like", "looks like", "like a…".
 */
export function countFillers(text: string): Record<string, number> {
  const counts: Record<string, number> = {}
  const add = (word: string) => (counts[word] = (counts[word] ?? 0) + 1)
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/\b(u+m+|u+h+|e+r+m+|hmm+|er)\b/g)) {
    const w = m[1]!
    add(/^u+h+$/.test(w) ? 'uh' : /^hmm+$/.test(w) ? 'hmm' : 'um')
  }
  for (const m of lower.matchAll(/\b(basically|actually)\b/g)) add(m[1]!)
  for (const m of lower.matchAll(/\blike\b/g)) {
    const before = lower.slice(Math.max(0, m.index - 12), m.index)
    const after = lower.slice(m.index + 4, m.index + 12)
    const setOff = /(^|[,.;!?])\s*$/.test(before) || /^\s*[,.]/.test(after)
    const joined = /\b(so|and|but|was|were)\s+$/.test(before)
    const beforeFiller = /^\s+(u+m+|u+h+)\b/.test(after)
    if (setOff || joined || beforeFiller) add('like')
  }
  return counts
}

const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0)

const duration = (s: TranscriptSegment) => Math.max(0, s.end - s.start)

/** Ends with a question mark (providers with punctuation) or opens like a question. */
export function isQuestionText(text: string): boolean {
  const t = text.trim()
  if (/\?["”')\]]*$/.test(t)) return true
  return /^(what|why|how|when|where|who|which|can you|could you|would you|tell me|walk me|do you|have you|did you|are you|is there)\b/i.test(
    t.split(/[.!]\s+/).pop() ?? ''
  )
}

export function computeSpeechStats(
  segments: readonly TranscriptSegment[],
  now: number
): SpeechStats {
  const spoken = segments
    .filter((s) => s.text.trim())
    .slice()
    .sort((a, b) => a.start - b.start)
  let meMs = 0
  let themMs = 0
  for (const s of spoken) {
    if (s.speaker === 'me') meMs += duration(s)
    else themMs += duration(s)
  }

  // Pace and fillers: the user's speech that ended within the window.
  const recent = spoken.filter((s) => s.speaker === 'me' && s.end >= now - RECENT_WINDOW_MS)
  const recentMs = recent.reduce((sum, s) => sum + duration(s), 0)
  const recentText = recent.map((s) => s.text).join(' ')
  const fillers = countFillers(recentText)
  const enough = recentMs >= MIN_SPEECH_MS
  const minutes = recentMs / 60_000

  // Replies to questions: Them's question, then the user's next segment (unless Them went on).
  let longPauses = 0
  let quickStarts = 0
  let lastReplyGapMs: number | null = null
  let waitingMs: number | null = null
  for (let i = 0; i < spoken.length; i++) {
    const s = spoken[i]!
    if (s.speaker !== 'them' || !s.isFinal || !isQuestionText(s.text)) continue
    const next = spoken[i + 1]
    if (!next) {
      waitingMs = Math.max(0, now - s.end)
      continue
    }
    if (next.speaker !== 'me') continue
    const gap = next.start - s.end
    lastReplyGapMs = gap
    if (gap >= LONG_PAUSE_MS) longPauses++
    else if (gap < QUICK_START_MS) quickStarts++
  }

  return {
    talkShare: meMs + themMs > 0 ? meMs / (meMs + themMs) : null,
    meMs,
    themMs,
    wpm: enough ? Math.round(countWords(recentText) / minutes) : null,
    fillersPerMin: enough ? Math.round((total(fillers) / minutes) * 10) / 10 : null,
    fillers,
    longPauses,
    quickStarts,
    lastReplyGapMs,
    waitingMs
  }
}

/** "You 62% · 168 wpm · 3 fillers/min · 1 long pause" (parts with no data yet are left out). */
export function formatSpeechStrip(stats: SpeechStats): string {
  const parts: string[] = []
  if (stats.talkShare !== null) parts.push(`You ${Math.round(stats.talkShare * 100)}%`)
  if (stats.wpm !== null) parts.push(`${stats.wpm} wpm`)
  if (stats.fillersPerMin !== null) {
    const n = stats.fillersPerMin
    parts.push(`${n >= 10 ? Math.round(n) : n} filler${n === 1 ? '' : 's'}/min`)
  }
  if (stats.longPauses > 0) {
    parts.push(`${stats.longPauses} long pause${stats.longPauses === 1 ? '' : 's'}`)
  }
  return parts.join(' · ')
}

export type NudgeId = 'slow-down' | 'pause-first' | 'fillers' | 'let-them-talk' | 'take-a-moment'

export interface Nudge {
  id: NudgeId
  text: string
}

export const NUDGE_TEXT: Record<NudgeId, string> = {
  'slow-down': 'Slow down',
  'pause-first': 'Pause, then answer',
  fillers: 'Fewer fillers: pause instead',
  'let-them-talk': 'Let them talk',
  'take-a-moment': 'Take a breath, then start with the headline'
}

/** A nudge stays this long, and the same one doesn't come back for NUDGE_COOLDOWN_MS. */
export const NUDGE_SHOW_MS = 6000
export const NUDGE_COOLDOWN_MS = 90_000
/** Fast speech (wpm). */
export const FAST_WPM = 170
export const MANY_FILLERS_PER_MIN = 6
/** Talking more than this share (by session type) after a few minutes. */
export const TALK_SHARE_LIMIT: Record<SessionMode, number> = {
  interview: 0.8,
  sales: 0.6,
  'client-meeting': 0.7,
  general: 0.75
}
const MIN_TALK_MS_FOR_SHARE = 3 * 60 * 1000

/** Which nudges apply now, most important first. */
export function nudgesFor(
  stats: SpeechStats,
  mode: SessionMode,
  previous?: SpeechStats
): NudgeId[] {
  const out: NudgeId[] = []
  // A reply that just started over / right after the question.
  if (
    previous &&
    stats.quickStarts > previous.quickStarts &&
    stats.lastReplyGapMs !== null &&
    stats.lastReplyGapMs < QUICK_START_MS
  ) {
    out.push('pause-first')
  }
  if (stats.waitingMs !== null && stats.waitingMs >= LONG_PAUSE_MS + 1000) out.push('take-a-moment')
  if (stats.wpm !== null && stats.wpm > FAST_WPM) out.push('slow-down')
  if (stats.fillersPerMin !== null && stats.fillersPerMin >= MANY_FILLERS_PER_MIN)
    out.push('fillers')
  if (
    stats.talkShare !== null &&
    stats.meMs + stats.themMs >= MIN_TALK_MS_FOR_SHARE &&
    stats.talkShare > TALK_SHARE_LIMIT[mode]
  ) {
    out.push('let-them-talk')
  }
  return out
}

/**
 * Shows one nudge at a time for NUDGE_SHOW_MS; the same nudge waits NUDGE_COOLDOWN_MS before it
 * can show again ("gentle": never a stream of them).
 */
export class NudgeTracker {
  private current: { id: NudgeId; until: number } | null = null
  private lastShown = new Map<NudgeId, number>()
  private previous: SpeechStats | undefined

  update(stats: SpeechStats, mode: SessionMode, now: number): Nudge | null {
    const candidates = nudgesFor(stats, mode, this.previous)
    this.previous = stats
    if (this.current && this.current.until > now) {
      return { id: this.current.id, text: NUDGE_TEXT[this.current.id] }
    }
    this.current = null
    for (const id of candidates) {
      const last = this.lastShown.get(id)
      if (last !== undefined && now - last < NUDGE_COOLDOWN_MS) continue
      this.lastShown.set(id, now)
      this.current = { id, until: now + NUDGE_SHOW_MS }
      return { id, text: NUDGE_TEXT[id] }
    }
    return null
  }

  reset(): void {
    this.current = null
    this.lastShown.clear()
    this.previous = undefined
  }
}
