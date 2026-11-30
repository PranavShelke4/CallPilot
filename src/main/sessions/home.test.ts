import { describe, expect, it, vi } from 'vitest'

vi.mock('../db/mongo', () => ({ getDb: async () => null }))
vi.mock('../logger', () => ({ createLogger: () => ({ info: vi.fn() }) }))
const { toHomeSession, listHomeSessions } = await import('./home')

describe('toHomeSession', () => {
  it('maps a v2 document', () => {
    expect(
      toHomeSession({
        _id: 'a',
        type: 'mock',
        title: 'Mock',
        company: 'Stripe',
        role: 'SWE',
        round: 'Onsite 2',
        status: 'ready',
        company_domain: 'stripe.com',
        scheduled_at: new Date('2026-12-02T09:00:00Z'),
        started_at: null,
        ended_at: null,
        created_at: new Date('2026-11-30T09:00:00Z'),
        duration_s: null
      })
    ).toMatchObject({
      id: 'a',
      type: 'mock',
      status: 'ready',
      round: 'Onsite 2',
      scheduledAt: '2026-12-02T09:00:00.000Z',
      startedAt: null
    })
  })

  it('reads a pre-v2 document (mode, no status)', () => {
    expect(
      toHomeSession({
        _id: 'old',
        mode: 'interview',
        created_at: new Date('2026-10-01T09:00:00Z'),
        ended_at: new Date('2026-10-01T10:00:00Z'),
        duration_s: 3600
      })
    ).toMatchObject({ type: 'interview', status: 'ended', durationS: 3600, company: '' })
  })

  it('no database: no list (Home asks to connect one)', async () => {
    expect(await listHomeSessions()).toBeNull()
  })
})
