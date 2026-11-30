/**
 * Home > Sessions: planned (ready), live and past sessions, from MongoDB (schema v2).
 */
import { randomUUID } from 'node:crypto'
import type { Document } from 'mongodb'
import {
  SESSION_STATUSES,
  SESSION_TYPES,
  type HomeSession,
  type PlannedSessionInput,
  type SessionStatus,
  type SessionType
} from '@shared/home'
import {
  modeForType,
  type DealContext,
  type Interviewer,
  type JdAnalysis,
  type SessionStyle
} from '@shared/wizard'
import { getDb } from '../db/mongo'
import { createLogger } from '../logger'

const log = createLogger('home')

/** Past sessions shown on Home (newest first). */
export const PAST_LIMIT = 200

const iso = (v: unknown): string | null =>
  v instanceof Date
    ? v.toISOString()
    : typeof v === 'string' && v
      ? new Date(v).toISOString()
      : null

const oneOf = <T extends string>(values: readonly T[], v: unknown, fallback: T): T =>
  values.includes(v as T) ? (v as T) : fallback

/** A sessions document as a Home row (tolerates pre-v2 and partial documents). */
export function toHomeSession(row: Document): HomeSession {
  const created = iso(row['created_at']) ?? new Date(0).toISOString()
  const type: SessionType = oneOf(
    SESSION_TYPES,
    row['type'],
    row['mode'] === 'interview' ? 'interview' : 'regular'
  )
  const status: SessionStatus = oneOf(
    SESSION_STATUSES,
    row['status'],
    row['ended_at'] ? 'ended' : 'live'
  )
  const duration = row['duration_s']
  return {
    id: String(row['_id']),
    type,
    title: String(row['title'] ?? ''),
    company: String(row['company'] ?? ''),
    role: String(row['role'] ?? ''),
    round: String(row['round'] ?? ''),
    status,
    companyDomain: String(row['company_domain'] ?? ''),
    scheduledAt: iso(row['scheduled_at']),
    startedAt: iso(row['started_at']),
    endedAt: iso(row['ended_at']),
    createdAt: created,
    durationS: typeof duration === 'number' ? duration : null
  }
}

/** Every ready / live session and the latest past ones. Null: no database configured. */
export async function listHomeSessions(): Promise<HomeSession[] | null> {
  const db = await getDb()
  if (!db) return null
  const sessions = db.collection('sessions')
  const [active, past] = await Promise.all([
    sessions
      .find({ status: { $in: ['ready', 'live'] } })
      .limit(200)
      .toArray(),
    sessions
      .find({ status: 'ended' }, { projection: { transcript: 0 } })
      .sort({ ended_at: -1 })
      .limit(PAST_LIMIT)
      .toArray()
  ])
  return [...active, ...past].map(toHomeSession)
}

/** Saves a planned session ("Ready to start"). Returns its id. */
export async function createPlannedSession(input: PlannedSessionInput): Promise<string> {
  const db = await getDb()
  if (!db) throw new Error('Planned sessions need a MongoDB connection (Settings > API keys).')
  const id = randomUUID()
  const company = input.company.trim()
  const role = input.role.trim()
  const now = new Date()
  await db.collection('sessions').insertOne({
    _id: id as never,
    title: [company, role].filter(Boolean).join(' · ') || 'Planned session',
    type: input.type,
    mode: modeForType(input.type),
    company,
    role,
    round: input.round?.trim() ?? '',
    company_domain: input.companyDomain?.trim() ?? '',
    language: input.language ?? 'en',
    model: '',
    interviewer: input.interviewers ?? [],
    resume_id: input.resumeId ?? null,
    jd_text: input.jdText?.trim() ?? '',
    jd: input.jd ?? null,
    deal: input.deal ?? null,
    instructions: input.style?.instructions.trim() ?? input.instructions?.trim() ?? '',
    style: input.style ?? null,
    status: 'ready',
    scheduled_at: input.scheduledAt ? new Date(input.scheduledAt) : null,
    started_at: null,
    ended_at: null,
    duration_s: null,
    cost_usd: null,
    created_at: now
  })
  log.info(`Planned a ${input.type} session`)
  return id
}

/** A planned session's record, for starting it. */
export async function getPlannedSession(id: string): Promise<Document | null> {
  const db = await getDb()
  if (!db) return null
  return db.collection('sessions').findOne({ _id: id as never })
}

/** Marks a planned session as running. */
export async function markSessionLive(id: string, startedAt: Date): Promise<void> {
  const db = await getDb()
  if (!db) return
  await db
    .collection('sessions')
    .updateOne({ _id: id as never }, { $set: { status: 'live', started_at: startedAt } })
}

/** Changes a planned session (only while it is still ready to start). */
export async function updatePlannedSession(id: string, input: PlannedSessionInput): Promise<void> {
  const db = await getDb()
  if (!db) throw new Error('Planned sessions need a MongoDB connection (Settings > API keys).')
  const company = input.company.trim()
  const role = input.role.trim()
  const result = await db.collection('sessions').updateOne(
    { _id: id as never, status: 'ready' },
    {
      $set: {
        title: [company, role].filter(Boolean).join(' · ') || 'Planned session',
        type: input.type,
        mode: modeForType(input.type),
        company,
        role,
        round: input.round?.trim() ?? '',
        company_domain: input.companyDomain?.trim() ?? '',
        language: input.language ?? 'en',
        jd_text: input.jdText?.trim() ?? '',
        instructions: input.style?.instructions.trim() ?? input.instructions?.trim() ?? '',
        resume_id: input.resumeId ?? null,
        interviewer: input.interviewers ?? [],
        jd: input.jd ?? null,
        deal: input.deal ?? null,
        style: input.style ?? null,
        scheduled_at: input.scheduledAt ? new Date(input.scheduledAt) : null
      }
    }
  )
  if (result.matchedCount === 0)
    throw new Error('Only sessions that have not started can be edited.')
}

/** A planned session's fields, for the wizard's Edit. */
export async function getPlannedInput(id: string): Promise<PlannedSessionInput | null> {
  const row = await getPlannedSession(id)
  if (!row) return null
  const scheduled = row['scheduled_at']
  return {
    type: toHomeSession(row).type,
    company: String(row['company'] ?? ''),
    role: String(row['role'] ?? ''),
    round: String(row['round'] ?? ''),
    companyDomain: String(row['company_domain'] ?? ''),
    language: String(row['language'] ?? 'en'),
    scheduledAt: scheduled instanceof Date ? scheduled.toISOString() : null,
    jdText: String(row['jd_text'] ?? ''),
    instructions: String(row['instructions'] ?? ''),
    resumeId: typeof row['resume_id'] === 'string' ? row['resume_id'] : null,
    interviewers: Array.isArray(row['interviewer']) ? (row['interviewer'] as Interviewer[]) : [],
    jd: (row['jd'] as JdAnalysis | null) ?? null,
    deal: (row['deal'] as DealContext | null) ?? null,
    ...(row['style'] ? { style: row['style'] as SessionStyle } : {})
  }
}

/** Companies from earlier sessions (with their website), for the wizard's autocomplete. */
export async function listCompanies(): Promise<{ company: string; domain: string }[]> {
  const db = await getDb()
  if (!db) return []
  const rows = await db
    .collection('sessions')
    .aggregate<{ _id: string; domain: string }>([
      { $match: { company: { $type: 'string', $ne: '' } } },
      { $sort: { created_at: -1 } },
      { $group: { _id: '$company', domain: { $first: '$company_domain' } } },
      { $limit: 300 }
    ])
    .toArray()
  return rows
    .map((r) => ({ company: r._id, domain: typeof r.domain === 'string' ? r.domain : '' }))
    .sort((a, b) => a.company.localeCompare(b.company))
}
