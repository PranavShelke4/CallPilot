/**
 * Per-user entitlement cache, so a proxied request reaches the provider without waiting on the
 * database. An entry holds the account, the active listening session and today's metered
 * usage. It is fresh for `freshMs`. After that it's still served (up to `maxStaleMs`) while a
 * refresh runs in the background, so steady traffic never waits on a store round trip.
 *
 * Only allowing answers come from the cache: when a cached entry would refuse a request, it's
 * reloaded and checked again. A user who just bought credits is never blocked by an old
 * entry. The cost is that losing access (a plan cancelled elsewhere) can take up to
 * `maxStaleMs` to show here. Routes that write to the account call `refresh()` afterwards.
 *
 * In memory, per instance (like the rate limits): with several instances each keeps its own.
 */
import type { CloudSession, Account } from './plans.js'
import type { Store } from './store.js'

export interface GateEntry {
  account: Account
  active: CloudSession | null
  /** UTC day (YYYY-MM-DD) the counters below are for. */
  day: string
  tokensToday: number
  searchesToday: number
  loadedAt: number
}

export interface GateOptions {
  freshMs?: number
  maxStaleMs?: number
  /** Most users kept (oldest dropped first). */
  maxEntries?: number
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10)
const startOfDay = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))

export class Gate {
  private entries = new Map<string, GateEntry>()
  private loading = new Map<string, Promise<GateEntry>>()
  private readonly freshMs: number
  private readonly maxStaleMs: number
  private readonly maxEntries: number

  constructor(
    private readonly store: Store,
    private readonly now: () => Date,
    options: GateOptions = {}
  ) {
    this.freshMs = options.freshMs ?? 15_000
    this.maxStaleMs = options.maxStaleMs ?? 120_000
    this.maxEntries = options.maxEntries ?? 50_000
  }

  /** Loads from the store (one round trip: the reads run in parallel). */
  refresh(userId: string, email: string): Promise<GateEntry> {
    const running = this.loading.get(userId)
    if (running) return running
    const load = (async () => {
      const now = this.now()
      const since = startOfDay(now)
      const [account, active, tokensToday, searchesToday] = await Promise.all([
        this.store.getAccount(userId, email),
        this.store.activeSession(userId),
        this.store.usageSince(userId, 'llm_tokens', since),
        this.store.usageSince(userId, 'search_requests', since)
      ])
      const entry: GateEntry = {
        account,
        active,
        day: dayOf(now),
        tokensToday,
        searchesToday,
        loadedAt: now.getTime()
      }
      this.entries.delete(userId) // re-insert: Map order = least recently loaded first
      this.entries.set(userId, entry)
      if (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value
        if (oldest !== undefined) this.entries.delete(oldest)
      }
      return entry
    })().finally(() => this.loading.delete(userId))
    this.loading.set(userId, load)
    return load
  }

  /** The cached entry (refreshed in the background when no longer fresh), else a load. */
  async get(userId: string, email: string): Promise<GateEntry> {
    const entry = this.usable(userId)
    if (!entry) return this.refresh(userId, email)
    if (this.now().getTime() - entry.loadedAt > this.freshMs)
      void this.refresh(userId, email).catch(() => {})
    return entry
  }

  /**
   * An entry for which `allows` is true, if there is one: the cached entry when it allows the
   * request, else a fresh load (returned either way, so the caller can explain a refusal).
   */
  async check(
    userId: string,
    email: string,
    allows: (entry: GateEntry) => boolean
  ): Promise<{ entry: GateEntry; ok: boolean; cached: boolean }> {
    const cached = this.usable(userId)
    if (cached && allows(cached)) {
      if (this.now().getTime() - cached.loadedAt > this.freshMs)
        void this.refresh(userId, email).catch(() => {})
      return { entry: cached, ok: true, cached: true }
    }
    const entry = await this.refresh(userId, email)
    return { entry, ok: allows(entry), cached: false }
  }

  /** Counts usage locally until the next refresh reads it back from the store. */
  addTokens(userId: string, tokens: number): void {
    const e = this.usable(userId)
    if (e) e.tokensToday += tokens
  }

  addSearch(userId: string): void {
    const e = this.usable(userId)
    if (e) e.searchesToday += 1
  }

  forget(userId: string): void {
    this.entries.delete(userId)
  }

  /** The entry if it's not too old and still for today (counters reset at midnight UTC). */
  private usable(userId: string): GateEntry | null {
    const e = this.entries.get(userId)
    if (!e) return null
    const now = this.now()
    if (now.getTime() - e.loadedAt > this.maxStaleMs || e.day !== dayOf(now)) return null
    return e
  }
}
