/**
 * Provider health: while a session is listening, every configured provider (a key is saved)
 * is pinged every 60 s and rated green / amber / red (see healthStatus). The UI gets the
 * result through providers:list and the providers:healthChanged event.
 *
 * Pings are free calls (list models, mint a short token, ping the database), so a long session
 * costs nothing. Perplexity has no free endpoint: its ping only checks that the API answers and
 * accepts the key, without running a search.
 */
import {
  HEALTH_INTERVAL_MS,
  healthStatus,
  UNKNOWN_HEALTH,
  type ProviderHealth
} from '@shared/providers'
import type { KeyProvider } from '@shared/keys'
import { createLogger } from '../logger'
import { PROVIDER_REGISTRY } from './registry'

const log = createLogger('provider-health')

export interface HealthDeps {
  /** True when a key is saved for the provider. */
  hasKey: (id: KeyProvider) => boolean
  /** Checks the provider with its saved key. */
  ping: (id: KeyProvider) => Promise<{ ok: boolean; message: string }>
  /** Called after each round with every provider's health. */
  onChange: (health: Record<string, ProviderHealth>) => void
  now?: () => number
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
}

export class HealthMonitor {
  private readonly health = new Map<KeyProvider, ProviderHealth>()
  private timer: unknown = null
  private running = false

  constructor(private readonly deps: HealthDeps) {}

  get monitoring(): boolean {
    return this.timer !== null
  }

  healthOf(id: KeyProvider): ProviderHealth {
    return this.health.get(id) ?? UNKNOWN_HEALTH
  }

  snapshot(): Record<string, ProviderHealth> {
    return Object.fromEntries(PROVIDER_REGISTRY.map((p) => [p.id, this.healthOf(p.id)]))
  }

  /** Checks now, then every 60 s until stop(). */
  start(): void {
    if (this.timer !== null) return
    const every = this.deps.setInterval ?? ((fn, ms) => setInterval(fn, ms))
    this.timer = every(() => void this.checkAll(), HEALTH_INTERVAL_MS)
    void this.checkAll()
  }

  stop(): void {
    if (this.timer === null) return
    ;(this.deps.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(this.timer)
    this.timer = null
  }

  /** One round: every configured provider in parallel. Skipped if the last is still going. */
  async checkAll(): Promise<void> {
    if (this.running) return
    this.running = true
    const now = this.deps.now ?? Date.now
    try {
      const ids = PROVIDER_REGISTRY.map((p) => p.id)
      await Promise.all(
        ids.map(async (id) => {
          if (!this.deps.hasKey(id)) {
            this.health.delete(id)
            return
          }
          const started = now()
          let result: { ok: boolean; message: string }
          try {
            result = await this.deps.ping(id)
          } catch (error) {
            result = { ok: false, message: error instanceof Error ? error.message : String(error) }
          }
          const latencyMs = Math.round(now() - started)
          const previous = this.health.get(id)?.status
          const status = healthStatus(result.ok, latencyMs, result.message)
          if (previous && previous !== status) log.info(`${id}: ${previous} -> ${status}`)
          this.health.set(id, {
            status,
            latencyMs,
            message: result.message,
            checkedAt: new Date(now()).toISOString()
          })
        })
      )
      this.deps.onChange(this.snapshot())
    } finally {
      this.running = false
    }
  }
}
