import { describe, expect, it } from 'vitest'
import type { LlmUsageEntry } from '@shared/llmModels'
import { FALLBACK_PRICE, formatUsd, requestCostUsd, sessionCost } from '@shared/pricing'
import { CostGuard } from './costGuard'

const entry = (model: string, inputTokens: number, outputTokens: number, cached = 0) =>
  ({
    id: 'x',
    provider: 'anthropic',
    model,
    startedAt: 0,
    durationMs: 0,
    inputTokens,
    outputTokens,
    cachedInputTokens: cached,
    estimated: false,
    status: 'ok',
    purpose: 'answer'
  }) as LlmUsageEntry

describe('pricing', () => {
  it('prices input, cached input and output per million tokens', () => {
    // Opus 5.5: $4 in, $0.20 cached, $20 out.
    expect(requestCostUsd('claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 0 })).toBe(4)
    expect(
      requestCostUsd('claude-opus-5-5', {
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        cachedInputTokens: 500_000
      })
    ).toBeCloseTo(2 + 0.1 + 2)
  })

  it('uses Haiku 5.5’s long-prompt rate card above 100K input tokens', () => {
    expect(
      requestCostUsd('claude-haiku-5-5', { inputTokens: 100_000, outputTokens: 0 })
    ).toBeCloseTo(0.01)
    expect(
      requestCostUsd('claude-haiku-5-5', { inputTokens: 200_000, outputTokens: 0 })
    ).toBeCloseTo(0.1)
  })

  it('counts unknown models at the fallback price and marks the total as estimated', () => {
    expect(requestCostUsd('gpt-6-luna', { inputTokens: 1_000_000, outputTokens: 0 })).toBe(
      FALLBACK_PRICE.input
    )
    expect(sessionCost([entry('claude-sonnet-5-5', 1_000_000, 0)])).toEqual({
      usd: 2,
      estimated: false
    })
    expect(sessionCost([entry('gpt-6-luna', 1, 1)]).estimated).toBe(true)
  })

  it('formats amounts', () => {
    expect(formatUsd(1.234)).toBe('$1.23')
    expect(formatUsd(0.004)).toBe('<$0.01')
    expect(formatUsd(0)).toBe('$0.00')
  })
})

describe('CostGuard', () => {
  it('warns once when a session passes the amount, and again after a reset', () => {
    const warnings: string[] = []
    let threshold = 1
    const guard = new CostGuard({ threshold: () => threshold, warn: (t) => warnings.push(t) })
    guard.add(entry('claude-opus-5-5', 100_000, 10_000)) // $0.60
    expect(warnings).toEqual([])
    guard.add(entry('claude-opus-5-5', 100_000, 10_000)) // $1.20
    guard.add(entry('claude-opus-5-5', 100_000, 10_000))
    expect(warnings).toEqual(['This session’s AI cost is $1.20 (warning at $1.00).'])
    expect(guard.total().usd).toBeCloseTo(1.8)
    guard.reset()
    expect(guard.total()).toEqual({ usd: 0, estimated: false })
    threshold = 0 // off
    guard.add(entry('claude-opus-5-5', 1_000_000, 1_000_000))
    expect(warnings).toHaveLength(1)
  })

  it('says “about” when a model has no verified price', () => {
    const warnings: string[] = []
    const guard = new CostGuard({ threshold: () => 0.5, warn: (t) => warnings.push(t) })
    guard.add(entry('gpt-6.2-sol', 100_000, 10_000))
    expect(warnings[0]).toBe('This session’s AI cost is about $0.60 (warning at $0.50).')
  })
})
