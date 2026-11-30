import { describe, expect, it } from 'vitest'
import {
  creditsView,
  extendSession,
  hasEntitlement,
  heartbeat,
  LIMITS,
  newAccount,
  renewPeriod,
  startSession
} from '../src/plans.js'

const t0 = new Date('2026-12-01T10:00:00Z')
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000)

describe('plans', () => {
  it('free trial: 5 sessions of 10 minutes, then out of credits', () => {
    let a = newAccount('u', 'u@example.com')
    for (let i = 0; i < LIMITS.trialSessions; i++) {
      const r = startSession(a, `s${i}`, t0)
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.session).toMatchObject({ source: 'trial', endsAt: at(10) })
      a = r.account
    }
    expect(startSession(a, 'six', t0)).toEqual({ ok: false, reason: 'out_of_credits' })
    expect(hasEntitlement(a, null, t0)).toBe(false)
  })

  it('credits: one credit buys a 60-minute block', () => {
    const a = { ...newAccount('u', ''), trialSessionsUsed: 5, credits: 2 }
    const r = startSession(a, 's', t0)
    expect(r.ok && r.account.credits).toBe(1)
    expect(r.ok && r.session.endsAt).toEqual(at(60))
  })

  it('a subscription comes first and has no block end', () => {
    const a = renewPeriod({ ...newAccount('u', ''), credits: 3 }, 'monthly', at(30 * 24 * 60))
    const r = startSession(a, 's', t0)
    expect(r.ok && r.session).toMatchObject({ source: 'subscription', endsAt: null })
    expect(r.ok && r.account.credits).toBe(3) // no credit spent
  })

  it('heartbeats charge elapsed minutes, at most 2 per beat', () => {
    const r = startSession(newAccount('u', ''), 's', t0)
    if (!r.ok) throw new Error('start')
    const one = heartbeat(r.account, r.session, at(1))
    expect(one).toMatchObject({ status: 'active', minutes: 1 })
    const gap = heartbeat(one.account, one.session, at(9)) // laptop slept: charged 2, not 8
    expect(gap.minutes).toBe(2)
    expect(gap.session.minutesUsed).toBe(3)
  })

  it('an expired block ends the session, or Auto-extend spends a credit', () => {
    const base = { ...newAccount('u', ''), trialSessionsUsed: 5, credits: 2 }
    const r = startSession(base, 's', t0)
    if (!r.ok) throw new Error('start')
    expect(heartbeat(r.account, { ...r.session, lastHeartbeatAt: at(59) }, at(60))).toMatchObject({
      status: 'expired',
      session: { ended: true }
    })

    const auto = heartbeat(
      { ...r.account, autoExtend: true },
      { ...r.session, lastHeartbeatAt: at(59) },
      at(60)
    )
    expect(auto.status).toBe('extended')
    expect(auto.account.credits).toBe(0)
    expect(auto.session.endsAt).toEqual(at(120))
  })

  it('reaching the fair-use cap only spends a credit with Auto-extend on', () => {
    const sub = {
      ...renewPeriod(
        { ...newAccount('u', ''), credits: 1, trialSessionsUsed: 5 },
        'monthly',
        at(43_200)
      ),
      periodMinutesUsed: LIMITS.subscriptionMinutesPerMonth - 1
    }
    const r = startSession(sub, 's', t0)
    if (!r.ok) throw new Error('start')
    const off = heartbeat(r.account, r.session, at(2))
    expect(off).toMatchObject({ status: 'expired', account: { credits: 1 } })
    const on = heartbeat({ ...r.account, autoExtend: true }, r.session, at(2))
    expect(on).toMatchObject({
      status: 'extended',
      account: { credits: 0 },
      session: { source: 'credit' }
    })
  })

  it('Extend adds 60 minutes from the block end', () => {
    const a = { ...newAccount('u', ''), credits: 1 }
    const r = startSession({ ...a, trialSessionsUsed: 5, credits: 2 }, 's', t0)
    if (!r.ok) throw new Error('start')
    const e = extendSession(r.account, r.session, at(55))
    expect(e.ok && e.session.endsAt).toEqual(at(120))
    expect(extendSession({ ...r.account, credits: 0 }, r.session, at(55)).ok).toBe(false)
  })

  it('creditsView reports what the app shows', () => {
    const r = startSession({ ...newAccount('u', ''), credits: 0 }, 's', t0)
    if (!r.ok) throw new Error('start')
    expect(creditsView(r.account, r.session, at(5))).toEqual({
      plan: 'trial',
      planStatus: 'active',
      credits: 0,
      trialSessionsLeft: 4,
      periodMinutesLeft: null,
      periodEndsAt: null,
      autoExtend: false,
      session: { id: 's', source: 'trial', endsAt: at(10).toISOString(), minutesLeft: 5 }
    })
  })
})
