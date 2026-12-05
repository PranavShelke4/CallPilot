import { describe, expect, it } from 'vitest'
import {
  computeSpeechStats,
  countFillers,
  formatSpeechStrip,
  isQuestionText,
  NUDGE_COOLDOWN_MS,
  NUDGE_SHOW_MS,
  NudgeTracker,
  type SpeechStats
} from './speech'
import type { TranscriptSegment } from './transcript'

let n = 0
const seg = (
  speaker: 'me' | 'them',
  start: number,
  end: number,
  text: string,
  isFinal = true
): TranscriptSegment => ({ id: `s${n++}`, speaker, start, end, text, isFinal })

/** `words` words of plain speech. */
const words = (count: number) => Array.from({ length: count }, () => 'word').join(' ')

describe('countFillers', () => {
  it('counts um / uh variants, basically, actually', () => {
    expect(countFillers('Um, so basically we, uh, umm actually shipped it. Uhh. Hmm.')).toEqual({
      um: 2,
      basically: 1,
      uh: 2,
      actually: 1,
      hmm: 1
    })
  })

  it('counts "like" only as a filler', () => {
    expect(countFillers('I like Go. It looks like a queue. I would like that.')).toEqual({})
    expect(countFillers('Like, we had, like, three services and like um the cache.')).toEqual({
      like: 3,
      um: 1
    })
    expect(countFillers('So like the latency was like, bad.')).toEqual({ like: 2 })
  })
})

describe('isQuestionText', () => {
  it('a question mark, or a question opening', () => {
    expect(isQuestionText('How would you scale it?')).toBe(true)
    expect(isQuestionText('Thanks. Walk me through your last project')).toBe(true)
    expect(isQuestionText('That sounds great.')).toBe(false)
  })
})

describe('computeSpeechStats', () => {
  it('talk share over the session, pace and fillers over the recent window', () => {
    const now = 1_000_000
    const segments = [
      seg('them', now - 100_000, now - 90_000, 'Tell me about your last project?'),
      // 30 s of the user: 85 words, 3 fillers.
      seg('me', now - 88_000, now - 58_000, `Um so basically ${words(80)} uh okay`),
      seg('them', now - 57_000, now - 50_000, 'Interesting, go on.')
    ]
    const stats = computeSpeechStats(segments, now)
    expect(stats.meMs).toBe(30_000)
    expect(stats.themMs).toBe(17_000)
    expect(stats.talkShare).toBeCloseTo(30 / 47)
    expect(stats.wpm).toBe(170) // 85 words in 0.5 min
    expect(stats.fillersPerMin).toBe(6)
    expect(stats.fillers).toEqual({ um: 1, basically: 1, uh: 1 })
    expect(stats.lastReplyGapMs).toBe(2000)
    expect(formatSpeechStrip(stats)).toBe('You 64% · 170 wpm · 6 fillers/min')
  })

  it('pace waits for enough speech; old speech leaves the window', () => {
    const now = 10_000_000
    const short = computeSpeechStats([seg('me', now - 5000, now, words(20))], now)
    expect(short.wpm).toBeNull()
    expect(formatSpeechStrip(short)).toBe('You 100%')
    const old = computeSpeechStats([seg('me', now - 600_000, now - 500_000, words(200))], now)
    expect(old.wpm).toBeNull()
    expect(old.talkShare).toBe(1)
  })

  it('long pauses and quick starts after questions; waiting on an unanswered question', () => {
    const t = 5_000_000
    const segments = [
      seg('them', t, t + 3000, 'How do you handle conflict?'),
      seg('me', t + 8000, t + 20_000, words(30)), // 5 s pause
      seg('them', t + 21_000, t + 24_000, 'What about deadlines?'),
      seg('me', t + 24_100, t + 30_000, words(15)), // jumped in
      seg('them', t + 31_000, t + 33_000, 'Great.'),
      seg('me', t + 33_100, t + 35_000, words(5)), // not a question: not counted
      seg('them', t + 36_000, t + 38_000, 'Any questions for us?')
    ]
    const stats = computeSpeechStats(segments, t + 45_000)
    expect(stats.longPauses).toBe(1)
    expect(stats.quickStarts).toBe(1)
    expect(stats.lastReplyGapMs).toBe(100)
    expect(stats.waitingMs).toBe(7000)
    expect(formatSpeechStrip(stats)).toContain('1 long pause')
  })

  it('a question Them followed up on themselves is not a pause', () => {
    const t = 0
    const stats = computeSpeechStats(
      [
        seg('them', t, t + 2000, 'Why?'),
        seg('them', t + 9000, t + 11_000, 'I mean, why that stack?'),
        seg('me', t + 11_200, t + 15_000, words(10))
      ],
      t + 16_000
    )
    expect(stats.longPauses).toBe(0)
    expect(stats.quickStarts).toBe(1)
  })
})

const base: SpeechStats = {
  talkShare: 0.5,
  meMs: 60_000,
  themMs: 60_000,
  wpm: 140,
  fillersPerMin: 1,
  fillers: {},
  longPauses: 0,
  quickStarts: 0,
  lastReplyGapMs: null,
  waitingMs: null
}

describe('NudgeTracker', () => {
  it('one nudge at a time, shown for a while, then a cooldown per nudge', () => {
    const tracker = new NudgeTracker()
    expect(tracker.update(base, 'interview', 0)).toBeNull()
    const fast = { ...base, wpm: 190, fillersPerMin: 8 }
    expect(tracker.update(fast, 'interview', 1000)).toEqual({ id: 'slow-down', text: 'Slow down' })
    // Still showing the same one.
    expect(tracker.update(fast, 'interview', 1000 + NUDGE_SHOW_MS - 1)!.id).toBe('slow-down')
    // Then the next applicable one; "slow down" is cooling down.
    expect(tracker.update(fast, 'interview', 1000 + NUDGE_SHOW_MS)!.id).toBe('fillers')
    expect(tracker.update(fast, 'interview', 1000 + 2 * NUDGE_SHOW_MS)).toBeNull()
    expect(tracker.update(fast, 'interview', 1000 + NUDGE_COOLDOWN_MS + 1)!.id).toBe('slow-down')
  })

  it('"pause, then answer" when a reply starts right over a question', () => {
    const tracker = new NudgeTracker()
    tracker.update(base, 'interview', 0)
    const jumped = { ...base, quickStarts: 1, lastReplyGapMs: -200 }
    expect(tracker.update(jumped, 'interview', 1000)).toEqual({
      id: 'pause-first',
      text: 'Pause, then answer'
    })
  })

  it('"let them talk" depends on the session type, after a few minutes', () => {
    const talky = { ...base, talkShare: 0.72, meMs: 150_000, themMs: 58_000 }
    expect(new NudgeTracker().update(talky, 'interview', 0)).toBeNull()
    expect(new NudgeTracker().update(talky, 'sales', 0)!.id).toBe('let-them-talk')
    expect(
      new NudgeTracker().update({ ...talky, meMs: 60_000, themMs: 20_000 }, 'sales', 0)
    ).toBeNull()
  })

  it('waiting long after a question: take a breath', () => {
    expect(new NudgeTracker().update({ ...base, waitingMs: 6000 }, 'interview', 0)!.id).toBe(
      'take-a-moment'
    )
  })
})
