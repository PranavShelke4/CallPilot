/**
 * Past sessions in the database: list/search, detail, notes, delete (with everything that
 * belongs to the session) and auto-delete after N days.
 */
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { Db, Document } from 'mongodb'
import type { SessionMode } from '@shared/answers'
import type { HubSpotSyncInfo, SessionReport } from '@shared/report'
import type { SessionDetail, SessionSummary } from '@shared/sessions'
import { getDb } from '../db/mongo'
import { createLogger } from '../logger'

const log = createLogger('history')

async function requireDb(): Promise<Db> {
  const db = await getDb()
  if (!db) throw new Error('Session history needs a MongoDB connection (Settings > API keys).')
  return db
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function toSummary(row: Document): SessionSummary {
  return {
    id: String(row['_id']),
    title: String(row['title'] ?? 'Session'),
    mode: (row['mode'] ?? 'general') as SessionMode,
    company: String(row['company'] ?? ''),
    createdAt: new Date(row['created_at'] as Date).toISOString(),
    durationS: typeof row['duration_s'] === 'number' ? row['duration_s'] : null,
    hasNotes: typeof row['notes'] === 'string' && row['notes'].length > 0
  }
}

/** Newest first; `query` matches title, company, notes or anything said in the transcript. */
export async function listSessions(query = ''): Promise<SessionSummary[]> {
  const db = await requireDb()
  const q = query.trim()
  let filter: Document = {}
  if (q) {
    const re = { $regex: escapeRegex(q), $options: 'i' }
    const spokenIn = await db.collection('transcript_segments').distinct('session_id', { text: re })
    filter = { $or: [{ title: re }, { company: re }, { notes: re }, { _id: { $in: spokenIn } }] }
  }
  const rows = await db
    .collection('sessions')
    .find(filter, { projection: { role: 0 } })
    .sort({ created_at: -1 })
    .limit(200)
    .toArray()
  return rows.map(toSummary)
}

export async function getSessionDetail(id: string): Promise<SessionDetail> {
  const db = await requireDb()
  const row = await db.collection('sessions').findOne({ _id: id as never })
  if (!row) throw new Error('That session no longer exists.')
  const [segments, answers, documents] = await Promise.all([
    db.collection('transcript_segments').find({ session_id: id }).sort({ start_ms: 1 }).toArray(),
    db.collection('answers').find({ session_id: id }).sort({ created_at: 1 }).toArray(),
    db
      .collection('documents')
      .find({ session_id: id }, { projection: { name: 1 } })
      .toArray()
  ])
  return {
    ...toSummary(row),
    role: String(row['role'] ?? ''),
    language: String(row['language'] ?? ''),
    model: String(row['model'] ?? ''),
    notes: typeof row['notes'] === 'string' ? row['notes'] : null,
    documents: documents.map((d) => String(d['name'])),
    segments: segments.map((s) => ({
      speaker: s['speaker'] === 'me' ? 'me' : 'them',
      text: String(s['text']),
      startMs: Number(s['start_ms'] ?? 0)
    })),
    answers: answers.map((a) => ({
      id: String(a['_id']),
      question: String(a['question'] ?? ''),
      answer: String(a['answer'] ?? ''),
      model: String(a['model'] ?? ''),
      createdAt: new Date(a['created_at'] as Date).toISOString(),
      edited: typeof a['original_answer'] === 'string',
      bankId: typeof a['bank_id'] === 'string' ? a['bank_id'] : undefined
    }))
  }
}

/**
 * Rewrites a saved answer (the Report). The first version is kept as original_answer. Returns
 * the question and the text before this edit (for the voice profile).
 */
export async function editAnswer(
  id: string,
  answer: string
): Promise<{ question: string; before: string }> {
  const db = await requireDb()
  const row = await db.collection('answers').findOne({ _id: id as never })
  if (!row) throw new Error('That answer is no longer saved')
  const before = String(row['answer'] ?? '')
  await db.collection('answers').updateOne(
    { _id: id as never },
    {
      $set: {
        answer,
        edited_at: new Date(),
        ...(typeof row['original_answer'] === 'string' ? {} : { original_answer: before })
      }
    }
  )
  return { question: String(row['question'] ?? ''), before }
}

/** The Session Report and the HubSpot sync saved on a session (null when there's none). */
export async function getReportFields(
  id: string
): Promise<{ report: SessionReport | null; hubspot: HubSpotSyncInfo | null }> {
  const db = await requireDb()
  const row = await db
    .collection('sessions')
    .findOne({ _id: id as never }, { projection: { report: 1, hubspot: 1 } })
  if (!row) throw new Error('That session no longer exists.')
  const report = row['report'] as SessionReport | undefined
  const hubspot = row['hubspot'] as HubSpotSyncInfo | undefined
  return {
    report: report && typeof report === 'object' ? report : null,
    hubspot: hubspot && typeof hubspot === 'object' ? hubspot : null
  }
}

/**
 * Saves the Session Report, with its Markdown as the session's notes (search, the Sessions
 * list, the export). False without a database or if the session isn't saved.
 */
export async function saveReport(
  id: string,
  report: SessionReport,
  markdown: string
): Promise<boolean> {
  const db = await getDb()
  if (!db) return false
  const result = await db.collection('sessions').updateOne(
    { _id: id as never },
    {
      $set: { report, notes: markdown, notes_model: report.model, notes_at: new Date() }
    }
  )
  return result.matchedCount === 1
}

export async function saveHubSpotSync(id: string, info: HubSpotSyncInfo): Promise<void> {
  const db = await requireDb()
  await db.collection('sessions').updateOne({ _id: id as never }, { $set: { hubspot: info } })
}

export function sessionScreenshotFolder(id: string): string {
  return join(app.getPath('userData'), 'screenshots', id)
}

/** Deletes a session with its transcript, answers, documents, chunks and screenshots. */
export async function deleteSession(id: string): Promise<void> {
  const db = await requireDb()
  const docIds = await db.collection('documents').distinct('_id', { session_id: id })
  await Promise.all([
    db.collection('transcript_segments').deleteMany({ session_id: id }),
    db.collection('answers').deleteMany({ session_id: id }),
    db.collection('chunks').deleteMany({ document_id: { $in: docIds.map(String) } })
  ])
  await db.collection('documents').deleteMany({ session_id: id })
  await db.collection('sessions').deleteOne({ _id: id as never })
  const folder = sessionScreenshotFolder(id)
  if (existsSync(folder)) rmSync(folder, { recursive: true, force: true })
  log.info('Session deleted')
}

/** Deletes sessions older than `days` (0 = keep forever). Returns how many were deleted. */
export async function deleteSessionsOlderThan(days: number, keepId?: string): Promise<number> {
  if (days <= 0) return 0
  const db = await getDb()
  if (!db) return 0
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  const old = await db
    .collection('sessions')
    .find({ created_at: { $lt: cutoff } }, { projection: { _id: 1 } })
    .toArray()
  let deleted = 0
  for (const row of old) {
    const id = String(row._id)
    if (id === keepId) continue
    await deleteSession(id)
    deleted++
  }
  if (deleted) log.info(`Auto-deleted ${deleted} session(s) older than ${days} days`)
  return deleted
}
