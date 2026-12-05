/**
 * Persistence for accounts, sessions, usage, payments and login handoffs. Two
 * implementations: Supabase Postgres (production) and memory (tests and local dev).
 */
import { newAccount, type Account, type CloudSession } from './plans.js'

export type UsageKind =
  | 'audio_minutes'
  | 'llm_tokens'
  | 'embedding_tokens'
  | 'search_requests'
  /** Audio relayed by the speech-to-text proxy (cost tracking; minutes are billed by heartbeat). */
  | 'stt_audio_seconds'

/** Kinds shown as tokens in the account's daily usage. */
export const TOKEN_KINDS: readonly UsageKind[] = ['llm_tokens', 'embedding_tokens']

export interface PaymentRecord {
  /** Gateway event id: recording the same event twice is refused (idempotent webhooks). */
  eventId: string
  gateway: 'stripe' | 'razorpay'
  userId: string
  product: string
  amount: number | null
  currency: string | null
  reference: string | null
}

export interface Store {
  /** The account, created (on the free trial) on first sight. */
  getAccount(userId: string, email: string): Promise<Account>
  findAccount(
    field: 'stripeCustomerId' | 'stripeSubscriptionId' | 'razorpaySubscriptionId',
    value: string
  ): Promise<Account | null>
  /**
   * Read-modify-write with optimistic concurrency: `change` may run more than once if another
   * request saved the account in between. Returns the saved account.
   */
  updateAccount(userId: string, email: string, change: (a: Account) => Account): Promise<Account>
  saveSession(session: CloudSession): Promise<void>
  getSession(id: string): Promise<CloudSession | null>
  activeSession(userId: string): Promise<CloudSession | null>
  addUsage(
    userId: string,
    kind: UsageKind,
    amount: number,
    meta?: Record<string, unknown>
  ): Promise<void>
  usageSince(userId: string, kind: UsageKind, since: Date): Promise<number>
  usageByDay(
    userId: string,
    days: number
  ): Promise<{ day: string; audioMinutes: number; tokens: number }[]>
  /** False if this gateway event was already recorded. */
  recordPayment(payment: PaymentRecord): Promise<boolean>
  putHandoff(codeHash: string, payload: string, expiresAt: Date): Promise<void>
  /** Returns the payload once and deletes it; null if unknown or expired. */
  takeHandoff(codeHash: string): Promise<string | null>
}

export class MemoryStore implements Store {
  accounts = new Map<string, Account>()
  sessions = new Map<string, CloudSession>()
  usage: { userId: string; kind: UsageKind; amount: number; at: Date }[] = []
  payments = new Map<string, PaymentRecord>()
  handoffs = new Map<string, { payload: string; expiresAt: Date }>()
  now: () => Date = () => new Date()

  async getAccount(userId: string, email: string): Promise<Account> {
    let a = this.accounts.get(userId)
    if (!a) {
      a = newAccount(userId, email)
      this.accounts.set(userId, a)
    }
    return { ...a }
  }

  async findAccount(
    field: 'stripeCustomerId' | 'stripeSubscriptionId' | 'razorpaySubscriptionId',
    value: string
  ) {
    for (const a of this.accounts.values()) if (a[field] === value) return { ...a }
    return null
  }

  async updateAccount(
    userId: string,
    email: string,
    change: (a: Account) => Account
  ): Promise<Account> {
    const current = await this.getAccount(userId, email)
    const next = { ...change(current), version: current.version + 1 }
    this.accounts.set(userId, next)
    return { ...next }
  }

  async saveSession(s: CloudSession) {
    this.sessions.set(s.id, { ...s })
  }

  async getSession(id: string) {
    const s = this.sessions.get(id)
    return s ? { ...s } : null
  }

  async activeSession(userId: string) {
    for (const s of this.sessions.values()) if (s.userId === userId && !s.ended) return { ...s }
    return null
  }

  async addUsage(userId: string, kind: UsageKind, amount: number) {
    this.usage.push({ userId, kind, amount, at: this.now() })
  }

  async usageSince(userId: string, kind: UsageKind, since: Date) {
    return this.usage
      .filter((u) => u.userId === userId && u.kind === kind && u.at >= since)
      .reduce((s, u) => s + u.amount, 0)
  }

  async usageByDay(userId: string, days: number) {
    const since = new Date(this.now().getTime() - days * 86_400_000)
    const byDay = new Map<string, { day: string; audioMinutes: number; tokens: number }>()
    for (const u of this.usage) {
      if (u.userId !== userId || u.at < since) continue
      const day = u.at.toISOString().slice(0, 10)
      const row = byDay.get(day) ?? { day, audioMinutes: 0, tokens: 0 }
      if (u.kind === 'audio_minutes') row.audioMinutes += u.amount
      else if (TOKEN_KINDS.includes(u.kind)) row.tokens += u.amount
      byDay.set(day, row)
    }
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
  }

  async recordPayment(p: PaymentRecord) {
    if (this.payments.has(p.eventId)) return false
    this.payments.set(p.eventId, p)
    return true
  }

  async putHandoff(codeHash: string, payload: string, expiresAt: Date) {
    this.handoffs.set(codeHash, { payload, expiresAt })
  }

  async takeHandoff(codeHash: string) {
    const h = this.handoffs.get(codeHash)
    this.handoffs.delete(codeHash)
    return h && h.expiresAt > this.now() ? h.payload : null
  }
}
