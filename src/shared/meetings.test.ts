import { describe, expect, it } from 'vitest'
import type { HomeSession } from './home'
import { detectMeeting, MeetingTracker, pickSession } from './meetings'

describe('detectMeeting', () => {
  it.each([
    ['Zoom Meeting', 'zoom'],
    ['Zoom Webinar', 'zoom'],
    ['Meeting with Dana Lee | Microsoft Teams', 'teams'],
    ['Call with Sam | Microsoft Teams', 'teams'],
    ['Weekly sync (Meeting) | Microsoft Teams', 'teams'],
    ['Webex Meeting', 'webex'],
    ["Dana's Personal Room | Webex", 'webex'],
    ['Meet - abc-defg-hij - Google Chrome', 'meet'],
    ['Meet – abc-defg-hij and 2 more pages - Personal - Microsoft​ Edge', 'meet'],
    ['Meet - abc-defg-hij - Microsoft Edge', 'meet']
  ])('%s → %s', (title, app) => {
    expect(detectMeeting(['Inbox - Outlook', title])).toEqual({ app, title })
  })

  it.each([
    'Zoom Workplace',
    'Chat | Microsoft Teams',
    'Calendar | Microsoft Teams',
    'Cisco Webex Meetings',
    'Meet - Google Chrome',
    'Google Meet - Google Chrome',
    'Meet - abc-defg-hij - Notepad',
    'How to run a meeting - YouTube - Google Chrome'
  ])('not a meeting: %s', (title) => {
    expect(detectMeeting([title])).toBeNull()
  })
})

describe('detectMeeting with process names', () => {
  it('a Meet title counts only from a browser process', () => {
    const title = 'Meet - abc-defg-hij'
    expect(detectMeeting([{ title, process: 'chrome' }])?.app).toBe('meet')
    expect(detectMeeting([{ title, process: 'msedge' }])?.app).toBe('meet')
    expect(detectMeeting([{ title, process: 'notepad' }])).toBeNull()
    // Unknown process (not on Windows): the browser's title suffix decides.
    expect(detectMeeting([{ title, process: '' }])).toBeNull()
    expect(detectMeeting([{ title: `${title} - Google Chrome`, process: '' }])?.app).toBe('meet')
  })
})

describe('MeetingTracker', () => {
  const zoom = { app: 'zoom' as const, title: 'Zoom Meeting' }

  it('starts at once and ends only after enough misses', () => {
    const t = new MeetingTracker(3)
    expect(t.update(null)).toBeNull()
    expect(t.update(zoom)).toEqual({ type: 'started', meeting: zoom })
    expect(t.update(zoom)).toBeNull()
    expect(t.update(null)).toBeNull()
    expect(t.update(null)).toBeNull()
    expect(t.update(zoom)).toBeNull() // came back (it was minimised): still the same meeting
    expect(t.update(null)).toBeNull()
    expect(t.update(null)).toBeNull()
    expect(t.update(null)).toEqual({ type: 'ended', meeting: zoom })
    expect(t.meeting).toBeNull()
    expect(t.update(zoom)?.type).toBe('started')
  })
})

describe('pickSession', () => {
  const now = Date.parse('2026-12-05T15:00:00Z')
  const session = (patch: Partial<HomeSession>): HomeSession => ({
    id: 'x',
    type: 'interview',
    title: '',
    company: '',
    role: '',
    round: '',
    status: 'ready',
    companyDomain: '',
    scheduledAt: null,
    startedAt: null,
    endedAt: null,
    createdAt: '2026-12-01T00:00:00Z',
    durationS: null,
    ...patch
  })
  const at = (min: number) => new Date(now + min * 60_000).toISOString()

  it('prefers the company named in the meeting title', () => {
    const sessions = [
      session({ id: 'soon', company: 'Acme', scheduledAt: at(5) }),
      session({ id: 'named', company: 'Stripe', scheduledAt: at(-200) })
    ]
    expect(pickSession(sessions, 'Stripe interview (Meeting) | Microsoft Teams', now)).toBe('named')
  })

  it('otherwise the session scheduled closest to now, within the window', () => {
    const sessions = [
      session({ id: 'far', scheduledAt: at(120) }),
      session({ id: 'late', scheduledAt: at(-20) }),
      session({ id: 'next', scheduledAt: at(10) }),
      session({ id: 'ended', status: 'ended', scheduledAt: at(0) })
    ]
    expect(pickSession(sessions, 'Zoom Meeting', now)).toBe('next')
    expect(pickSession([session({ id: 'far', scheduledAt: at(120) })], 'Zoom Meeting', now)).toBe(
      null
    )
    expect(pickSession([session({ id: 'unscheduled' })], 'Zoom Meeting', now)).toBeNull()
  })
})
