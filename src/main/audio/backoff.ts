/**
 * Restart delay after the n-th consecutive capture failure: 1s, 2s, 4s, 8s, 16s, then
 * 30s, each with +-20% jitter so restarts don't line up with a periodic fault.
 */
export const BACKOFF_BASE_MS = 1000
export const BACKOFF_MAX_MS = 30_000

export function backoffDelay(failures: number, random: () => number = Math.random): number {
  const exponent = Math.max(0, failures - 1)
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** exponent)
  const jitter = 1 + (random() * 2 - 1) * 0.2
  return Math.round(base * jitter)
}
