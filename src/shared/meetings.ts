/**
 * Meeting detection (Settings › General, off by default): window titles are checked every few
 * seconds for a Zoom meeting, a Teams call, a Webex meeting or a Google Meet tab in Chrome / Edge
 * (a browser window's title is its active tab). Pure, so it's testable.
 */
import type { HomeSession } from './home'

export const MEETING_APPS = ['zoom', 'teams', 'webex', 'meet'] as const
export type MeetingApp = (typeof MEETING_APPS)[number]

export const MEETING_APP_LABELS: Record<MeetingApp, string> = {
  zoom: 'Zoom',
  teams: 'Microsoft Teams',
  webex: 'Webex',
  meet: 'Google Meet'
}

/** Poll interval; it backs off when a check is slow (keeps CPU under 1%). */
export const POLL_MS = 5_000
export const MAX_POLL_MS = 20_000
/** A check slower than this (1% of the interval) doubles the interval. */
export const SLOW_CHECK_MS = 50
/** The meeting counts as ended after this many checks without it (minimised windows blink). */
export const END_AFTER_MISSES = 6

/** A window: its title and process name ('' when unknown, e.g. not on Windows). */
export interface WindowEntry {
  title: string
  process: string
}

const BROWSER_PROCESS = /^(chrome|msedge|brave|chromium)$/i
// Edge writes "Microsoft\u200b Edge" (a zero-width space) in its titles.
const BROWSER_TITLE = /(Google Chrome|Microsoft\u200b? Edge|Chromium|Brave)\s*$/i

const RULES: { app: MeetingApp; test: (title: string, process: string) => boolean }[] = [
  // "Zoom Meeting", "Zoom Webinar" (not "Zoom Workplace", the app's home window).
  { app: 'zoom', test: (t) => /\bzoom (meeting|webinar)\b/i.test(t) },
  // "Meeting with Dana | Microsoft Teams", "Call with Sam | Microsoft Teams",
  // "Weekly sync (Meeting) | Microsoft Teams". Not "Chat | Microsoft Teams".
  {
    app: 'teams',
    test: (t) =>
      /\|\s*Microsoft Teams\b/i.test(t) &&
      /\b(meeting|call|calling|meet now)\b/i.test(t.split('|')[0] ?? '')
  },
  // "Webex Meeting", "Dana's Personal Room | Webex", "Meeting | Webex". Not the app's home.
  {
    app: 'webex',
    test: (t) =>
      /\bwebex\b/i.test(t) &&
      /\b(meeting|personal room|webinar)\b/i.test(t) &&
      !/^(cisco )?webex meetings$/i.test(t.trim())
  },
  // "Meet - abc-defg-hij - Google Chrome", "Meet – abc-defg-hij and 2 more pages - Microsoft Edge",
  // from a browser (by process when it's known, else by the title's suffix).
  {
    app: 'meet',
    test: (t, p) =>
      /\bMeet\s*[-–—:]\s*[a-z]{3}-[a-z]{4}-[a-z]{3}\b/.test(t) &&
      (p ? BROWSER_PROCESS.test(p) : BROWSER_TITLE.test(t))
  }
]

export interface DetectedMeeting {
  app: MeetingApp
  /** The window title that matched. */
  title: string
}

/** The first meeting found among the windows (or bare titles), or null. */
export function detectMeeting(windows: readonly (WindowEntry | string)[]): DetectedMeeting | null {
  const list = windows.map((w) => (typeof w === 'string' ? { title: w, process: '' } : w))
  for (const rule of RULES) {
    const found = list.find((w) => rule.test(w.title, w.process))
    if (found) return { app: rule.app, title: found.title }
  }
  return null
}

export type TrackerEvent =
  { type: 'started'; meeting: DetectedMeeting } | { type: 'ended'; meeting: DetectedMeeting }

/** Turns checks into start / end events: starts at once, ends after END_AFTER_MISSES misses. */
export class MeetingTracker {
  private current: DetectedMeeting | null = null
  private misses = 0

  constructor(private readonly endAfter = END_AFTER_MISSES) {}

  get meeting(): DetectedMeeting | null {
    return this.current
  }

  update(found: DetectedMeeting | null): TrackerEvent | null {
    if (found) {
      this.misses = 0
      if (this.current) {
        this.current = found // same meeting (the title may change)
        return null
      }
      this.current = found
      return { type: 'started', meeting: found }
    }
    if (!this.current) return null
    if (++this.misses < this.endAfter) return null
    const ended = this.current
    this.current = null
    this.misses = 0
    return { type: 'ended', meeting: ended }
  }

  reset(): void {
    this.current = null
    this.misses = 0
  }
}

/** Ready sessions this far from their scheduled time still match a meeting. */
const BEFORE_MS = 30 * 60_000
const AFTER_MS = 90 * 60_000

/**
 * The "Ready to start" session to preselect: the company named in the meeting's title wins;
 * otherwise the one scheduled closest to now (from 30 min ahead to 90 min ago). Null when none
 * fits (the prompt then offers a session without a plan).
 */
export function pickSession(
  sessions: readonly HomeSession[],
  meetingTitle: string,
  now: number
): string | null {
  const ready = sessions.filter((s) => s.status === 'ready')
  const title = meetingTitle.toLowerCase()
  const named = ready.filter((s) => {
    const company = s.company.trim().toLowerCase()
    return company.length >= 2 && title.includes(company)
  })
  const distance = (s: HomeSession) => {
    const at = s.scheduledAt ? Date.parse(s.scheduledAt) : NaN
    if (!Number.isFinite(at)) return Number.POSITIVE_INFINITY
    const delta = at - now
    return delta > BEFORE_MS || delta < -AFTER_MS ? Number.POSITIVE_INFINITY : Math.abs(delta)
  }
  const byTime = (list: HomeSession[]) => [...list].sort((a, b) => distance(a) - distance(b))
  if (named.length) return byTime(named)[0]!.id
  const timed = byTime(ready).filter((s) => distance(s) !== Number.POSITIVE_INFINITY)
  return timed[0]?.id ?? null
}

/** What the meeting prompt shows. */
export type MeetingPrompt =
  | {
      kind: 'start'
      app: MeetingApp
      /** Ready sessions to choose from (preselected first when one matched). */
      sessions: { id: string; label: string }[]
      selectedId: string | null
    }
  | { kind: 'end'; app: MeetingApp }
