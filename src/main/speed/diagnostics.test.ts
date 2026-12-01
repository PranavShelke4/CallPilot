import { describe, expect, it } from 'vitest'
import type { WarmTtft } from '@shared/latency'
import {
  fastLaneSuggestion,
  quantile,
  shouldSuggestFastLane,
  speedTips,
  stageMs,
  stageStats
} from './diagnostics'
import { badgeMs, EMPTY_LATENCY, LatencyTimeline, type TimelineRow } from './timeline'

const T0 = 1_700_000_000_000

/** A drafted answer: speech ends at T0, the eager signal 300 ms later, the end of turn at 450. */
function draftRow(id: string, extra = 0): TimelineRow {
  return {
    id,
    startedAt: T0 + 300,
    latency: {
      ...EMPTY_LATENCY,
      speech_end: T0,
      eager_eot: T0 + 300,
      eot: T0 + 450,
      bank_ms: 12,
      llm_start: T0 + 315,
      first_token: T0 + 600 + extra,
      first_line_rendered: T0 + 700 + extra,
      done: T0 + 2000 + extra
    }
  }
}

describe('LatencyTimeline', () => {
  it('keeps the first value of each step, but lets the end of turn correct speech end', () => {
    const t = new LatencyTimeline(() => T0)
    t.start('a', T0)
    t.patch('a', { speech_end: T0 - 100, eager_eot: T0 }) // tentative, at the eager signal
    t.patch('a', { first_token: T0 + 400 })
    t.patch('a', { first_token: T0 + 900 }) // an Expand later: the first one stands
    t.patch('a', { speech_end: T0 - 80, eot: T0 + 150 }, { correct: true })
    expect(t.get('a')!.latency).toMatchObject({
      speech_end: T0 - 80,
      eager_eot: T0,
      eot: T0 + 150,
      first_token: T0 + 400
    })
  })

  it('badge = first line on screen − speech end (or − the request without a turn)', () => {
    expect(badgeMs(draftRow('a'))).toBe(700)
    const typed: TimelineRow = {
      id: 'b',
      startedAt: T0,
      latency: { ...EMPTY_LATENCY, first_line_rendered: T0 + 950 }
    }
    expect(badgeMs(typed)).toBe(950)
    expect(badgeMs({ ...typed, latency: EMPTY_LATENCY })).toBeNull() // not on screen yet
  })

  it('reports only finished answers, drops discarded drafts, and keeps a bounded history', () => {
    const t = new LatencyTimeline(() => T0)
    t.start('done')
    t.patch('done', { done: T0 })
    t.start('streaming')
    t.start('dropped')
    t.patch('dropped', { first_line_rendered: T0 })
    t.delete('dropped')
    expect(t.recent().map((r) => r.id)).toEqual(['done'])
    for (let i = 0; i < 300; i++) t.start(`x${i}`)
    expect(t.has('done')).toBe(false) // oldest pushed out
  })
})

describe('stage stats', () => {
  it('computes each stage per answer, null where it does not apply', () => {
    const row = draftRow('a')
    expect(stageMs(row, 'turn')).toBe(450)
    expect(stageMs(row, 'bank')).toBe(12)
    expect(stageMs(row, 'provider')).toBe(285)
    expect(stageMs(row, 'render')).toBe(100)
    expect(stageMs(row, 'firstLine')).toBe(700)
    expect(stageMs(row, 'full')).toBe(2000)
    const bank: TimelineRow = {
      id: 'b',
      startedAt: T0,
      latency: { ...EMPTY_LATENCY, bank_ms: 8, first_line_rendered: T0 + 40, done: T0 }
    }
    expect(stageMs(bank, 'provider')).toBeNull()
  })

  it('p50 / p95 per stage over the answers', () => {
    const rows = Array.from({ length: 20 }, (_, i) => draftRow(`a${i}`, i * 50))
    const stats = stageStats(rows)
    const first = stats.find((s) => s.stage === 'firstLine')!
    expect(first.count).toBe(20)
    expect(first.p50).toBe(
      quantile(
        rows.map((r) => badgeMs(r)!),
        0.5
      )
    )
    expect(first.p95).toBeGreaterThan(first.p50)
    expect(stats.find((s) => s.stage === 'turn')).toMatchObject({ p50: 450, p95: 450 })
  })
})

const warm = (
  provider: string,
  label: string,
  ttftMs: number,
  lane: WarmTtft['lane']
): WarmTtft => ({
  provider,
  label,
  model: `${provider}-model`,
  ttftMs,
  lane,
  measuredAt: T0
})

describe('tips', () => {
  it('names a provider several times faster than the fast lane', () => {
    const tips = speedTips({
      warm: [warm('anthropic', 'Anthropic', 400, 'fast'), warm('groq', 'Groq', 100, null)],
      stages: [],
      modelTurnDetection: true
    })
    expect(tips[0]).toMatch(
      /^Groq TTFT 4× faster than your current fast lane \(100 ms vs Anthropic 400 ms\)/
    )
  })

  it('stays quiet when the fast lane is already the fastest', () => {
    expect(
      speedTips({
        warm: [warm('groq', 'Groq', 90, 'fast'), warm('openai', 'OpenAI', 120, null)],
        stages: [],
        modelTurnDetection: true
      })
    ).toEqual([])
  })

  it('suggests Flux when ending a turn is slow without model turn detection', () => {
    const stages = stageStats(
      Array.from({ length: 5 }, (_, i) => ({
        ...draftRow(`a${i}`),
        latency: { ...draftRow(`a${i}`).latency, eot: T0 + 900 }
      }))
    )
    expect(speedTips({ warm: [], stages, modelTurnDetection: false })[0]).toMatch(/Deepgram Flux/)
    expect(speedTips({ warm: [], stages, modelTurnDetection: true })).toEqual([])
  })
})

describe('the one-time fast-lane suggestion', () => {
  it('fires when the median of the last 5 answers is above 1.5 s, once', () => {
    expect(shouldSuggestFastLane([2000, 2100, 1900, 2500], false)).toBe(false) // only 4
    expect(shouldSuggestFastLane([2000, 2100, 1900, 2500, 600], false)).toBe(true)
    expect(shouldSuggestFastLane([2000, 2100, 1900, 2500, 600], true)).toBe(false) // shown
    expect(shouldSuggestFastLane([400, 500, 2000, 2100, 600], false)).toBe(false) // p50 600
    // Only the last 5 count.
    expect(shouldSuggestFastLane([3000, 3000, 3000, 500, 500, 500, 700, 800], false)).toBe(false)
  })

  it('names the fastest measured provider', () => {
    expect(
      fastLaneSuggestion(2100, [
        warm('anthropic', 'Anthropic', 420, 'fast'),
        warm('cerebras', 'Cerebras', 80, null)
      ])
    ).toBe(
      'Answers take 2.1 s to appear. Cerebras answers faster (80 ms to first token): switch the fast lane in Settings › AI & Answers.'
    )
    expect(fastLaneSuggestion(1800, [])).toMatch(/Groq or Cerebras/)
  })
})
