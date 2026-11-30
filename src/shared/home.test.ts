import { describe, expect, it } from 'vitest'
import {
  companyDomain,
  companyLogoUrl,
  formatDuration,
  groupSessions,
  letterAvatar,
  type HomeSession
} from './home'

const s = (over: Partial<HomeSession>): HomeSession => ({
  id: 'x',
  type: 'interview',
  title: '',
  company: 'Acme',
  role: 'Engineer',
  round: '',
  status: 'ready',
  companyDomain: '',
  scheduledAt: null,
  startedAt: null,
  endedAt: null,
  createdAt: '2026-11-01T10:00:00Z',
  durationS: null,
  ...over
})

describe('groupSessions', () => {
  const sessions = [
    s({ id: 'later', scheduledAt: '2026-12-05T10:00:00Z' }),
    s({ id: 'soon', scheduledAt: '2026-12-01T10:00:00Z' }),
    s({ id: 'live', status: 'live' }),
    s({ id: 'old', status: 'ended', endedAt: '2026-10-01T10:00:00Z', type: 'regular' }),
    s({ id: 'new', status: 'ended', endedAt: '2026-11-20T10:00:00Z', company: 'Globex' })
  ]

  it('puts live first, then by scheduled time; past newest first', () => {
    const { active, past } = groupSessions(sessions, 'all', '')
    expect(active.map((x) => x.id)).toEqual(['live', 'soon', 'later'])
    expect(past.map((x) => x.id)).toEqual(['new', 'old'])
  })

  it('filters by tab and search', () => {
    expect(groupSessions(sessions, 'regular', '').past.map((x) => x.id)).toEqual(['old'])
    const sales = [s({ id: 'deal', type: 'sales' }), s({ id: 'client', type: 'client' })]
    expect(groupSessions(sales, 'regular', '').active.map((x) => x.id)).toEqual(['deal', 'client'])
    expect(groupSessions(sessions, 'all', 'glob').past.map((x) => x.id)).toEqual(['new'])
    expect(groupSessions(sessions, 'mock', '')).toEqual({ active: [], past: [] })
  })
})

describe('company logos', () => {
  it('uses the given domain, else guesses one from the name', () => {
    expect(companyDomain('Stripe', 'https://www.stripe.com/jobs')).toBe('stripe.com')
    expect(companyDomain('Acme Corp, Inc.')).toBe('acme.com')
    expect(companyDomain('Tata Consultancy Services Ltd')).toBe('tataconsultancyservices.com')
    expect(companyDomain('  ')).toBe('')
  })

  it('builds a favicon URL, or none without a domain', () => {
    expect(companyLogoUrl('stripe.com')).toContain('domain=stripe.com')
    expect(companyLogoUrl('')).toBeNull()
  })

  it('letter avatar: first letter, stable colour', () => {
    expect(letterAvatar('google')).toEqual(letterAvatar('Google'))
    expect(letterAvatar('  42 Labs').letter).toBe('4')
    expect(letterAvatar('').letter).toBe('?')
  })
})

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDuration(45)).toBe('45s')
    expect(formatDuration(720)).toBe('12m')
    expect(formatDuration(3900)).toBe('1h 05m')
    expect(formatDuration(null)).toBe('')
  })
})
