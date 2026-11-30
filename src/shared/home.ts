/**
 * The Home window's sessions: planned (ready), running (live) and past (ended), with the fields
 * the session wizard fills in. Stored in MongoDB (`sessions` collection, schema v2).
 */
import type { DealContext, Interviewer, JdAnalysis, SessionStyle } from './wizard'

export const SESSION_TYPES = ['interview', 'sales', 'client', 'regular', 'mock'] as const
export type SessionType = (typeof SESSION_TYPES)[number]

export const SESSION_TYPE_LABELS: Record<SessionType, string> = {
  interview: 'Interview',
  sales: 'Sales',
  client: 'Client',
  regular: 'Regular',
  mock: 'Mock'
}

export const SESSION_STATUSES = ['ready', 'live', 'ended'] as const
export type SessionStatus = (typeof SESSION_STATUSES)[number]

/** One row in Home > Sessions. */
export interface HomeSession {
  id: string
  type: SessionType
  title: string
  company: string
  role: string
  round: string
  status: SessionStatus
  /** Website domain for the logo (e.g. "stripe.com"); '' = guessed from the company name. */
  companyDomain: string
  /** ISO times; null when not set / not yet. */
  scheduledAt: string | null
  startedAt: string | null
  endedAt: string | null
  createdAt: string
  durationS: number | null
}

export interface HomeSessionList {
  /** Ready to start and live, soonest first. */
  active: HomeSession[]
  /** Ended, newest first. */
  past: HomeSession[]
}

/** What the wizard (or a quick add) saves for a planned session. */
export interface PlannedSessionInput {
  type: SessionType
  company: string
  role: string
  round?: string | undefined
  companyDomain?: string | undefined
  language?: string | undefined
  scheduledAt?: string | null | undefined
  jdText?: string | undefined
  instructions?: string | undefined
  /** The resume to use (Home > Resumes); null = none. */
  resumeId?: string | null | undefined
  interviewers?: Interviewer[] | undefined
  /** The job description analysed (step 3). */
  jd?: JdAnalysis | null | undefined
  /** Sales / client calls: the deal (step 3). */
  deal?: DealContext | null | undefined
  style?: SessionStyle | undefined
}

/** Home > Sessions filter tabs ("Regular" also lists sales and client calls). */
export type SessionTab = 'all' | 'interview' | 'regular' | 'mock'

export function tabFor(type: SessionType): Exclude<SessionTab, 'all'> {
  return type === 'interview' || type === 'mock' ? type : 'regular'
}

/** Puts sessions in the two sections (and the right order) for a tab and a search. */
export function groupSessions(
  sessions: readonly HomeSession[],
  tab: SessionTab,
  query: string
): HomeSessionList {
  const q = query.trim().toLowerCase()
  const shown = sessions.filter(
    (s) =>
      (tab === 'all' || tabFor(s.type) === tab) &&
      (!q || [s.title, s.company, s.role, s.round].some((v) => v.toLowerCase().includes(q)))
  )
  const time = (iso: string | null) => (iso ? Date.parse(iso) : Number.POSITIVE_INFINITY)
  const active = shown
    .filter((s) => s.status !== 'ended')
    // Live first, then by scheduled time (unscheduled last), then newest created.
    .sort(
      (a, b) =>
        Number(b.status === 'live') - Number(a.status === 'live') ||
        time(a.scheduledAt) - time(b.scheduledAt) ||
        Date.parse(b.createdAt) - Date.parse(a.createdAt)
    )
  const past = shown
    .filter((s) => s.status === 'ended')
    .sort((a, b) => Date.parse(b.endedAt ?? b.createdAt) - Date.parse(a.endedAt ?? a.createdAt))
  return { active, past }
}

/**
 * The company's website domain: the one given, else a guess from the name
 * ("Acme Corp, Inc." -> "acmecorp.com").
 */
export function companyDomain(company: string, given = ''): string {
  const explicit = given
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
  if (explicit) return explicit
  const slug = company
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|limited|corp|corporation|co|gmbh|plc|pvt|private)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '')
  return slug ? `${slug}.com` : ''
}

/**
 * Logo URL for a company: a favicon service (clearbit-style: domain in, image out). Rows fall
 * back to a letter avatar when it fails or there's no domain.
 */
export function companyLogoUrl(domain: string): string | null {
  if (!domain) return null
  return `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(domain)}`
}

/** Letter avatar: the first letter and a stable colour for a name. */
export function letterAvatar(name: string): { letter: string; hue: number } {
  const clean = name.trim()
  const letter = (clean.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase()
  let hash = 0
  for (const ch of clean.toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
  return { letter, hue: hash % 360 }
}

/** "1h 05m", "12m", "45s"; '' when unknown. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds < 0) return ''
  if (seconds < 60) return `${Math.round(seconds)}s`
  const m = Math.round(seconds / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}
