/**
 * LLM prices (USD per million tokens), for the session cost guard. An estimate: providers bill
 * the real amount.
 *
 * Anthropic prices are from the Claude API model docs (checked 2026-12-01). Models without a
 * verified price here are counted at FALLBACK_PRICE (the Opus 5.5 rate, on the high side so the
 * guard warns early rather than late) and the cost is marked as estimated.
 */
import type { LlmUsageEntry } from './llmModels'

export interface ModelPrice {
  input: number
  output: number
  /** Input tokens read from the prompt cache. */
  cachedInput: number
  /** A second rate card for long prompts (more than `aboveTokens` input tokens). */
  long?: { aboveTokens: number; input: number; output: number; cachedInput: number }
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  'claude-fable-5-2': { input: 8, output: 40, cachedInput: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cachedInput: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cachedInput: 0.1 },
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    cachedInput: 0.01,
    long: { aboveTokens: 100_000, input: 0.5, output: 2.5, cachedInput: 0.05 }
  }
}

export const FALLBACK_PRICE: ModelPrice = { input: 4, output: 20, cachedInput: 0.2 }

/** One request's cost in USD. */
export function requestCostUsd(
  model: string,
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number | undefined }
): number {
  const price = MODEL_PRICES[model] ?? FALLBACK_PRICE
  const rate = price.long && usage.inputTokens > price.long.aboveTokens ? price.long : price
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens)
  return (
    ((usage.inputTokens - cached) * rate.input +
      cached * rate.cachedInput +
      usage.outputTokens * rate.output) /
    1_000_000
  )
}

/** A session's cost from its usage log. `estimated`: some model has no verified price. */
export function sessionCost(entries: readonly LlmUsageEntry[]): {
  usd: number
  estimated: boolean
} {
  let usd = 0
  let estimated = false
  for (const e of entries) {
    usd += requestCostUsd(e.model, e)
    if (!MODEL_PRICES[e.model]) estimated = true
  }
  return { usd, estimated }
}

/** "$0.42", "$1.20", "<$0.01". */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01'
  return `$${usd.toFixed(2)}`
}
