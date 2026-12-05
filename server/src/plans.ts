/**
 * Plans, credits and listening sessions. Pure functions over plain records, so the rules are
 * easy to test and the store only has to persist the results.
 *
 *   Free trial  5 sessions × 10 minutes
 *   Monthly     subscription; listening is unlimited up to a fair-use cap per month
 *   Yearly      same, billed yearly (the cap resets monthly)
 *   Credits     pay as you go: 1 credit = a 60-minute block, credits never expire
 *
 * A listening session draws from, in order: an active subscription, the trial, credits.
 * Trial and credit sessions run in time blocks; when a block ends, Auto-extend (or the
 * Extend button) spends one more credit for another 60 minutes.
 */
import type { Credits, PlanId, PlanStatus, SessionSource } from './contract.js'

export const LIMITS = {
  trialSessions: 5,
  trialSessionMinutes: 10,
  minutesPerCredit: 60,
  /** Fair use for subscriptions, per month. */
  subscriptionMinutesPerMonth: 3000,
  /** LLM tokens (in + out) per user per UTC day: protects against runaway usage. */
  dailyTokens: {
    none: 0,
    trial: 300_000,
    monthly: 3_000_000,
    yearly: 3_000_000,
    credits: 2_000_000
  } as Record<PlanId, number>,
  /** Web searches per user per UTC day. */
  dailySearches: {
    none: 0,
    trial: 50,
    monthly: 500,
    yearly: 500,
    credits: 300
  } as Record<PlanId, number>,
  /** The app warns when a block has this many minutes left. */
  lowMinutes: 5,
  /** A heartbeat never counts more than this many minutes (gaps aren't charged). */
  maxHeartbeatMinutes: 2
} as const

export interface Account {
  userId: string
  email: string
  plan: PlanId
  planStatus: PlanStatus
  credits: number
  trialSessionsUsed: number
  periodMinutesUsed: number
  periodEndsAt: Date | null
  autoExtend: boolean
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
  razorpaySubscriptionId: string | null
  /** Optimistic-concurrency version (the store increments it on every save). */
  version: number
}

export interface CloudSession {
  id: string
  userId: string
  source: SessionSource
  startedAt: Date
  /** End of the current time block (trial/credit); null for subscription sessions. */
  endsAt: Date | null
  minutesUsed: number
  lastHeartbeatAt: Date
  ended: boolean
}

export function newAccount(userId: string, email: string): Account {
  return {
    userId,
    email,
    plan: 'trial',
    planStatus: 'active',
    credits: 0,
    trialSessionsUsed: 0,
    periodMinutesUsed: 0,
    periodEndsAt: null,
    autoExtend: false,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    razorpaySubscriptionId: null,
    version: 0
  }
}

const MINUTE = 60_000

export function hasSubscription(a: Account, now: Date): boolean {
  return (
    (a.plan === 'monthly' || a.plan === 'yearly') &&
    a.planStatus === 'active' &&
    !!a.periodEndsAt &&
    a.periodEndsAt > now
  )
}

function subscriptionMinutesLeft(a: Account, now: Date): number | null {
  if (!hasSubscription(a, now)) return null
  return Math.max(0, LIMITS.subscriptionMinutesPerMonth - a.periodMinutesUsed)
}

export function trialSessionsLeft(a: Account): number {
  return Math.max(0, LIMITS.trialSessions - a.trialSessionsUsed)
}

/** Can the user use the cloud at all right now (answers, embeddings)? */
export function hasEntitlement(a: Account, active: CloudSession | null, now: Date): boolean {
  if (active && !active.ended) return true
  return (subscriptionMinutesLeft(a, now) ?? 0) > 0 || trialSessionsLeft(a) > 0 || a.credits > 0
}

export type StartResult =
  { ok: true; account: Account; session: CloudSession } | { ok: false; reason: 'out_of_credits' }

/** Starts a listening session, choosing what pays for it. */
export function startSession(account: Account, id: string, now: Date): StartResult {
  const a = { ...account }
  const base = {
    id,
    userId: a.userId,
    startedAt: now,
    minutesUsed: 0,
    lastHeartbeatAt: now,
    ended: false
  }
  if ((subscriptionMinutesLeft(a, now) ?? 0) > 0) {
    return { ok: true, account: a, session: { ...base, source: 'subscription', endsAt: null } }
  }
  if (trialSessionsLeft(a) > 0) {
    a.trialSessionsUsed += 1
    return {
      ok: true,
      account: a,
      session: {
        ...base,
        source: 'trial',
        endsAt: new Date(now.getTime() + LIMITS.trialSessionMinutes * MINUTE)
      }
    }
  }
  if (a.credits >= 1) {
    a.credits -= 1
    return {
      ok: true,
      account: a,
      session: {
        ...base,
        source: 'credit',
        endsAt: new Date(now.getTime() + LIMITS.minutesPerCredit * MINUTE)
      }
    }
  }
  return { ok: false, reason: 'out_of_credits' }
}

/** Spends one credit to add a 60-minute block (from the block end, or now if it has passed). */
export function extendSession(
  account: Account,
  session: CloudSession,
  now: Date
): { ok: true; account: Account; session: CloudSession } | { ok: false } {
  if (account.credits < 1 || session.ended) return { ok: false }
  const from = session.endsAt && session.endsAt > now ? session.endsAt : now
  return {
    ok: true,
    account: { ...account, credits: account.credits - 1 },
    session: {
      ...session,
      source: session.source === 'subscription' ? 'credit' : session.source,
      endsAt: new Date(from.getTime() + LIMITS.minutesPerCredit * MINUTE)
    }
  }
}

export interface HeartbeatResult {
  status: 'active' | 'extended' | 'expired'
  account: Account
  session: CloudSession
  /** Minutes charged by this heartbeat. */
  minutes: number
}

/**
 * The app sends a heartbeat every minute while listening. The time since the last one is
 * charged (at most 2 minutes, so gaps aren't), then the block is checked: expired blocks
 * are extended with a credit if Auto-extend is on, or the session ends.
 */
export function heartbeat(account: Account, session: CloudSession, now: Date): HeartbeatResult {
  const a = { ...account }
  let s = { ...session }
  if (s.ended) return { status: 'expired', account: a, session: s, minutes: 0 }
  const minutes = Math.min(
    LIMITS.maxHeartbeatMinutes,
    Math.max(0, (now.getTime() - s.lastHeartbeatAt.getTime()) / MINUTE)
  )
  s.minutesUsed += minutes
  s.lastHeartbeatAt = now

  if (s.source === 'subscription') {
    a.periodMinutesUsed += minutes
    if ((subscriptionMinutesLeft(a, now) ?? 0) > 0)
      return { status: 'active', account: a, session: s, minutes }
    // Fair-use cap reached (or the subscription lapsed): fall back to a credit block.
    s.endsAt = now
  }

  if (s.endsAt && now >= s.endsAt) {
    // Spending a credit always needs the user's consent: Auto-extend (or the Extend button).
    if (a.autoExtend) {
      const extended = extendSession(a, s, now)
      if (extended.ok)
        return { status: 'extended', account: extended.account, session: extended.session, minutes }
    }
    s = { ...s, ended: true }
    return { status: 'expired', account: a, session: s, minutes }
  }
  return { status: 'active', account: a, session: s, minutes }
}

/** A new billing period (renewal): the fair-use minutes start again. */
export function renewPeriod(a: Account, plan: 'monthly' | 'yearly', periodEndsAt: Date): Account {
  return { ...a, plan, planStatus: 'active', periodEndsAt, periodMinutesUsed: 0 }
}

export function creditsView(a: Account, session: CloudSession | null, now: Date): Credits {
  const active = session && !session.ended ? session : null
  return {
    plan: a.plan,
    planStatus: a.planStatus,
    credits: a.credits,
    trialSessionsLeft: trialSessionsLeft(a),
    periodMinutesLeft: subscriptionMinutesLeft(a, now),
    periodEndsAt: a.periodEndsAt?.toISOString() ?? null,
    autoExtend: a.autoExtend,
    session: active
      ? {
          id: active.id,
          source: active.source,
          endsAt: active.endsAt?.toISOString() ?? null,
          minutesLeft: active.endsAt
            ? Math.max(
                0,
                Math.round(((active.endsAt.getTime() - now.getTime()) / MINUTE) * 10) / 10
              )
            : subscriptionMinutesLeft(a, now)
        }
      : null
  }
}
