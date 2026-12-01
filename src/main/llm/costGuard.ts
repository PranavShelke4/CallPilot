/**
 * Cost guard: adds up a session's LLM cost as requests finish and warns once when it passes
 * the amount set in Settings (0 = off). Answers keep working; it only warns.
 */
import { formatUsd, requestCostUsd, MODEL_PRICES } from '@shared/pricing'
import type { LlmUsageEntry } from '@shared/llmModels'

export class CostGuard {
  private usd = 0
  private estimated = false
  private warned = false

  constructor(
    private readonly deps: {
      /** The warning amount in USD; 0 = off. */
      threshold(): number
      warn(text: string): void
    }
  ) {}

  add(entry: LlmUsageEntry): void {
    this.usd += requestCostUsd(entry.model, entry)
    if (!MODEL_PRICES[entry.model]) this.estimated = true
    const threshold = this.deps.threshold()
    if (this.warned || threshold <= 0 || this.usd < threshold) return
    this.warned = true
    this.deps.warn(
      `This session’s AI cost is ${this.estimated ? 'about ' : ''}${formatUsd(this.usd)} (warning at ${formatUsd(threshold)}).`
    )
  }

  /** The session's cost so far. */
  total(): { usd: number; estimated: boolean } {
    return { usd: this.usd, estimated: this.estimated }
  }

  /** A new session. */
  reset(): void {
    this.usd = 0
    this.estimated = false
    this.warned = false
  }
}
