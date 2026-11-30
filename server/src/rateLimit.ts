/**
 * Per-IP and per-user rate limits (sliding one-minute window, in memory). With several
 * server instances each counts separately; put a shared store (e.g. Redis) behind this if
 * you scale out.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Records a hit; returns the seconds to wait if over `limit` per minute, else 0. */
  hit(key: string, limit: number): number {
    const now = this.now()
    const windowStart = now - 60_000
    const list = (this.hits.get(key) ?? []).filter((t) => t > windowStart)
    if (list.length >= limit) {
      this.hits.set(key, list)
      return Math.max(1, Math.ceil((list[0]! + 60_000 - now) / 1000))
    }
    list.push(now)
    this.hits.set(key, list)
    if (this.hits.size > 50_000) this.prune(windowStart)
    return 0
  }

  private prune(windowStart: number): void {
    for (const [key, list] of this.hits)
      if (!list.some((t) => t > windowStart)) this.hits.delete(key)
  }
}
