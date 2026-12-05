/** Store on Supabase Postgres (service-role key; see supabase/migrations). */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Account, CloudSession } from './plans.js'
import { newAccount } from './plans.js'
import { TOKEN_KINDS, type PaymentRecord, type Store, type UsageKind } from './store.js'

type Row = Record<string, unknown>

const toAccount = (r: Row): Account => ({
  userId: String(r['user_id']),
  email: String(r['email'] ?? ''),
  plan: r['plan'] as Account['plan'],
  planStatus: r['plan_status'] as Account['planStatus'],
  credits: Number(r['credits']),
  trialSessionsUsed: Number(r['trial_sessions_used']),
  periodMinutesUsed: Number(r['period_minutes_used']),
  periodEndsAt: r['period_ends_at'] ? new Date(String(r['period_ends_at'])) : null,
  autoExtend: Boolean(r['auto_extend']),
  stripeCustomerId: (r['stripe_customer_id'] as string | null) ?? null,
  stripeSubscriptionId: (r['stripe_subscription_id'] as string | null) ?? null,
  razorpaySubscriptionId: (r['razorpay_subscription_id'] as string | null) ?? null,
  version: Number(r['version'])
})

const fromAccount = (a: Account): Row => ({
  user_id: a.userId,
  email: a.email,
  plan: a.plan,
  plan_status: a.planStatus,
  credits: a.credits,
  trial_sessions_used: a.trialSessionsUsed,
  period_minutes_used: a.periodMinutesUsed,
  period_ends_at: a.periodEndsAt?.toISOString() ?? null,
  auto_extend: a.autoExtend,
  stripe_customer_id: a.stripeCustomerId,
  stripe_subscription_id: a.stripeSubscriptionId,
  razorpay_subscription_id: a.razorpaySubscriptionId
})

const toSession = (r: Row): CloudSession => ({
  id: String(r['id']),
  userId: String(r['user_id']),
  source: r['source'] as CloudSession['source'],
  startedAt: new Date(String(r['started_at'])),
  endsAt: r['ends_at'] ? new Date(String(r['ends_at'])) : null,
  minutesUsed: Number(r['minutes_used']),
  lastHeartbeatAt: new Date(String(r['last_heartbeat_at'])),
  ended: Boolean(r['ended'])
})

function check<T>(result: { data: T | null; error: { message: string } | null }): T | null {
  if (result.error) throw new Error(`Database: ${result.error.message}`)
  return result.data
}

/** Rows of a list query ([] when there are none). */
function rowsOf<T>(result: { data: T[] | null; error: { message: string } | null }): T[] {
  return check(result) ?? []
}

export class SupabaseStore implements Store {
  private db: SupabaseClient

  constructor(url: string, serviceRoleKey: string) {
    this.db = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  }

  async getAccount(userId: string, email: string): Promise<Account> {
    const found = check(
      await this.db.from('accounts').select('*').eq('user_id', userId).maybeSingle()
    )
    if (found) return toAccount(found)
    const fresh = newAccount(userId, email)
    // Insert on first sight; if another request inserted it first, read that row.
    await this.db
      .from('accounts')
      .upsert(
        { ...fromAccount(fresh), version: 0 },
        { onConflict: 'user_id', ignoreDuplicates: true }
      )
    return toAccount(
      check(await this.db.from('accounts').select('*').eq('user_id', userId).single())!
    )
  }

  async findAccount(
    field: 'stripeCustomerId' | 'stripeSubscriptionId' | 'razorpaySubscriptionId',
    value: string
  ) {
    const column = {
      stripeCustomerId: 'stripe_customer_id',
      stripeSubscriptionId: 'stripe_subscription_id',
      razorpaySubscriptionId: 'razorpay_subscription_id'
    }[field]
    const row = check(await this.db.from('accounts').select('*').eq(column, value).maybeSingle())
    return row ? toAccount(row) : null
  }

  async updateAccount(
    userId: string,
    email: string,
    change: (a: Account) => Account
  ): Promise<Account> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.getAccount(userId, email)
      const next = change(current)
      const updated = rowsOf(
        await this.db
          .from('accounts')
          .update({
            ...fromAccount(next),
            version: current.version + 1,
            updated_at: new Date().toISOString()
          })
          .eq('user_id', userId)
          .eq('version', current.version)
          .select('*')
      )
      if (updated.length === 1) return toAccount(updated[0]!)
      // Someone else saved in between: read again and re-apply.
    }
    throw new Error('Account is busy, try again')
  }

  async saveSession(s: CloudSession) {
    check(
      await this.db.from('cloud_sessions').upsert({
        id: s.id,
        user_id: s.userId,
        source: s.source,
        started_at: s.startedAt.toISOString(),
        ends_at: s.endsAt?.toISOString() ?? null,
        minutes_used: s.minutesUsed,
        last_heartbeat_at: s.lastHeartbeatAt.toISOString(),
        ended: s.ended
      })
    )
  }

  async getSession(id: string) {
    const row = check(await this.db.from('cloud_sessions').select('*').eq('id', id).maybeSingle())
    return row ? toSession(row) : null
  }

  async activeSession(userId: string) {
    const rows = rowsOf(
      await this.db
        .from('cloud_sessions')
        .select('*')
        .eq('user_id', userId)
        .eq('ended', false)
        .order('started_at', { ascending: false })
        .limit(1)
    )
    return rows[0] ? toSession(rows[0]) : null
  }

  async addUsage(userId: string, kind: UsageKind, amount: number, meta?: Record<string, unknown>) {
    check(
      await this.db
        .from('usage_events')
        .insert({ user_id: userId, kind, amount, meta: meta ?? null })
    )
  }

  async usageSince(userId: string, kind: UsageKind, since: Date) {
    const rows = rowsOf(
      await this.db
        .from('usage_events')
        .select('amount')
        .eq('user_id', userId)
        .eq('kind', kind)
        .gte('created_at', since.toISOString())
    )
    return rows.reduce((sum, r) => sum + Number(r.amount), 0)
  }

  async usageByDay(userId: string, days: number) {
    const since = new Date(Date.now() - days * 86_400_000)
    const rows = rowsOf(
      await this.db
        .from('usage_events')
        .select('kind, amount, created_at')
        .eq('user_id', userId)
        .gte('created_at', since.toISOString())
        .limit(50_000)
    )
    const byDay = new Map<string, { day: string; audioMinutes: number; tokens: number }>()
    for (const r of rows) {
      const day = String(r.created_at).slice(0, 10)
      const row = byDay.get(day) ?? { day, audioMinutes: 0, tokens: 0 }
      if (r.kind === 'audio_minutes') row.audioMinutes += Number(r.amount)
      else if (TOKEN_KINDS.includes(r.kind as UsageKind)) row.tokens += Number(r.amount)
      byDay.set(day, row)
    }
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
  }

  async recordPayment(p: PaymentRecord) {
    const { error } = await this.db.from('payments').insert({
      event_id: p.eventId,
      gateway: p.gateway,
      user_id: p.userId,
      product: p.product,
      amount: p.amount,
      currency: p.currency,
      reference: p.reference
    })
    if (!error) return true
    if (error.code === '23505') return false // already recorded (duplicate webhook)
    throw new Error(`Database: ${error.message}`)
  }

  async putHandoff(codeHash: string, payload: string, expiresAt: Date) {
    check(
      await this.db
        .from('auth_handoffs')
        .insert({ code_hash: codeHash, payload, expires_at: expiresAt.toISOString() })
    )
  }

  async takeHandoff(codeHash: string) {
    const rows = rowsOf(
      await this.db
        .from('auth_handoffs')
        .delete()
        .eq('code_hash', codeHash)
        .select('payload, expires_at')
    )
    const row = rows[0]
    return row && new Date(String(row.expires_at)) > new Date() ? String(row.payload) : null
  }
}
