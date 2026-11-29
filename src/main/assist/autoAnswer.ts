/** Auto Answer's rate limit: at most one automatic answer per few seconds. */

/** At most one auto answer per this interval. */
export const AUTO_ANSWER_INTERVAL_MS = 5000

/** Allows one action per interval; calls in between are refused (not queued). */
export class RateLimiter {
  private last: number | null = null

  constructor(
    private readonly intervalMs: number,
    private readonly now: () => number = Date.now
  ) {}

  tryAcquire(): boolean {
    const now = this.now()
    if (this.last !== null && now - this.last < this.intervalMs) return false
    this.last = now
    return true
  }

  reset(): void {
    this.last = null
  }
}

/** What to do with a detected question: answer it now, or leave it as a chip. */
export function autoAnswerDecision(
  enabled: boolean,
  limiter: RateLimiter
): 'answer' | 'off' | 'rate-limited' {
  if (!enabled) return 'off'
  return limiter.tryAcquire() ? 'answer' : 'rate-limited'
}
