/**
 * The current session and saving it to the database.
 *
 * A session starts from the New session form (title, mode, company, role, language, model,
 * documents), from the tray's "New session", or implicitly when the app starts. Its record
 * is written on first use (first transcript line or answer), so empty sessions leave nothing
 * behind. Saving is best-effort: without a database the app works the same, it just doesn't
 * keep history.
 */
import { randomUUID } from 'node:crypto'
import type { AnyBulkWriteOperation } from 'mongodb'
import type { SessionMode } from '@shared/answers'
import type { SessionInfo, SessionSetup } from '@shared/sessions'
import type { TranscriptUpdate } from '@shared/transcript'
import type { LatencyJson } from '@shared/latency'
import type { DealContext, JdAnalysis } from '@shared/wizard'
import { getDb } from '../db/mongo'
import type { ParsedDocument } from '../documents/parse'
import { createLogger } from '../logger'
import { getSettings } from '../settings'

const log = createLogger('sessions')

export interface SessionDocument {
  id: string
  name: string
  type: string
  text: string
}

/** A planned session's details for the answer prompt. */
export interface SessionPlan {
  round: string
  interviewers: string[]
  jd: JdAnalysis | null
  deal: DealContext | null
}

export interface CurrentSession {
  id: string
  title: string
  mode: SessionMode
  language: string
  /** Model id the session was started with ('' = provider default at the time). */
  model: string
  company: string
  role: string
  startedAt: number
  /** Set when the user ends the session (End). A new one starts when listening starts. */
  endedAt: number | null
  /** Planned sessions (wizard): instructions, context (round, JD, deal) and resume text. */
  instructions: string
  context: string
  resumeText: string
  /** Planned sessions: the same details, structured (the answer prompt's static prefix). */
  plan: SessionPlan | null
  documents: SessionDocument[]
}

interface SegmentRow {
  _id: string
  session_id: string
  speaker: string
  text: string
  start_ms: number
  end_ms: number
  /** Order of the turn in the session (both speakers). */
  turn_index: number | null
  /** speech_end / eot_received (ms from session start), with turn-detecting speech-to-text. */
  speech_end_ms: number | null
  eot_received_ms: number | null
}

const FLUSH_MS = 2000

let current: CurrentSession = blankSession(randomUUID(), Date.now(), 'general', 'en', '')
/** Sessions whose record is in the database. */
const savedIds = new Set<string>()
let pendingSegments = new Map<string, SegmentRow>()
let flushTimer: ReturnType<typeof setTimeout> | null = null

function defaultTitle(at: number): string {
  const d = new Date(at)
  return `Session ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
}

function blankSession(
  id: string,
  at: number,
  mode: SessionMode,
  language: string,
  model: string
): CurrentSession {
  return {
    id,
    title: defaultTitle(at),
    mode,
    language,
    model,
    company: '',
    role: '',
    startedAt: at,
    endedAt: null,
    instructions: '',
    context: '',
    resumeText: '',
    plan: null,
    documents: []
  }
}

export function currentSession(): Readonly<CurrentSession> {
  return current
}

export function sessionInfo(): SessionInfo {
  return {
    id: current.id,
    title: current.title,
    mode: current.mode,
    startedAt: new Date(current.startedAt).toISOString(),
    endedAt: current.endedAt === null ? null : new Date(current.endedAt).toISOString(),
    documents: current.documents.map((d) => d.name)
  }
}

/** Starts tracking a new session (the previous one should be ended first). */
export function beginSession(
  id: string,
  defaults: { mode: SessionMode; language: string; model: string },
  setup?: Partial<SessionSetup>,
  documents: ParsedDocument[] = []
): CurrentSession {
  const at = Date.now()
  current = {
    ...blankSession(
      id,
      at,
      setup?.mode ?? defaults.mode,
      setup?.language ?? defaults.language,
      setup?.model ?? defaults.model
    ),
    title: setup?.title?.trim() || defaultTitle(at),
    company: setup?.company?.trim() ?? '',
    role: setup?.role?.trim() ?? '',
    documents: documents.map((d) => ({
      id: randomUUID(),
      name: d.name,
      type: d.type,
      text: d.text
    }))
  }
  pendingSegments = new Map()
  // A session started from the form is saved right away (with its documents).
  if (setup) void ensureSaved(current)
  return current
}

/** The planned session's wizard details for the answer prompt. */
export function setSessionContext(details: {
  instructions: string
  context: string
  resumeText: string
  plan?: SessionPlan | null
}): void {
  current.instructions = details.instructions
  current.context = details.context
  current.resumeText = details.resumeText
  current.plan = details.plan ?? null
}

/**
 * Continues a session that's already in the database (a planned one from Home): the record
 * exists, so later writes update it instead of creating one.
 */
export function adoptSavedSession(id: string): void {
  savedIds.add(id)
}

/** Writes the session record (and its documents) if it isn't saved yet. */
async function ensureSaved(session: CurrentSession): Promise<boolean> {
  if (savedIds.has(session.id)) return true
  const db = await getDb()
  if (!db) return false
  try {
    await db.collection('sessions').updateOne(
      { _id: session.id as never },
      {
        $setOnInsert: {
          title: session.title,
          mode: session.mode,
          language: session.language,
          model: session.model,
          company: session.company,
          role: session.role,
          created_at: new Date(session.startedAt),
          // Schema v2 (Home): a session saved this way is running now.
          type: session.mode === 'interview' ? 'interview' : 'regular',
          status: 'live',
          round: '',
          company_domain: '',
          interviewer: null,
          resume_id: null,
          jd_text: '',
          jd: null,
          instructions: '',
          style: null,
          scheduled_at: null,
          started_at: new Date(session.startedAt),
          ended_at: null,
          duration_s: null,
          cost_usd: null
        }
      },
      { upsert: true }
    )
    if (session.documents.length) {
      await db.collection('documents').insertMany(
        session.documents.map((d) => ({
          _id: d.id as never,
          session_id: session.id,
          name: d.name,
          type: d.type,
          text: d.text,
          created_at: new Date()
        }))
      )
    }
    savedIds.add(session.id)
    return true
  } catch (error) {
    log.warn(`Couldn't save the session: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

/** Final transcript lines are queued and written in small batches. */
export function recordTranscriptUpdate(update: TranscriptUpdate): void {
  if (update.type !== 'upsert') return
  const { segment } = update
  if (!segment.isFinal || !segment.text.trim()) return
  if (!getSettings().saveTranscripts) return
  pendingSegments.set(segment.id, {
    _id: segment.id,
    session_id: current.id,
    speaker: segment.speaker,
    text: segment.text.trim(),
    start_ms: Math.max(0, segment.start - current.startedAt),
    end_ms: Math.max(0, segment.end - current.startedAt),
    turn_index: segment.turnIndex ?? null,
    speech_end_ms:
      segment.speechEndAt != null ? Math.max(0, segment.speechEndAt - current.startedAt) : null,
    eot_received_ms:
      segment.eotReceivedAt != null ? Math.max(0, segment.eotReceivedAt - current.startedAt) : null
  })
  flushTimer ??= setTimeout(() => void flushSegments(), FLUSH_MS)
}

/** Takes the queued lines (synchronously, so they stay with the session they belong to). */
function takePending(): SegmentRow[] {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  const rows = [...pendingSegments.values()]
  pendingSegments = new Map()
  return rows
}

async function writeSegments(session: CurrentSession, rows: SegmentRow[]): Promise<void> {
  if (rows.length === 0 || !(await ensureSaved(session))) return
  const db = await getDb()
  if (!db) return
  const ops: AnyBulkWriteOperation<SegmentRow>[] = rows.map((row) => ({
    replaceOne: { filter: { _id: row._id }, replacement: row, upsert: true }
  }))
  try {
    await db.collection<SegmentRow>('transcript_segments').bulkWrite(ops, { ordered: false })
  } catch (error) {
    log.warn(
      `Couldn't save transcript lines: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

export async function flushSegments(): Promise<void> {
  await writeSegments(current, takePending())
}

export interface AnswerRecord {
  id: string
  question: string
  answer: string
  model: string
  tokensIn: number
  tokensOut: number
  createdAt: number
  /** The answer's latency timeline (SPEC B5), saved as latency_json. */
  latency?: LatencyJson | undefined
}

export async function recordAnswer(record: AnswerRecord): Promise<void> {
  const session = current
  if (!(await ensureSaved(session))) return
  const db = await getDb()
  if (!db) return
  try {
    // Upsert: an expanded answer is saved again with its longer text.
    await db.collection('answers').replaceOne(
      { _id: record.id as never },
      {
        session_id: session.id,
        question: record.question,
        answer: record.answer,
        model: record.model,
        tokens_in: record.tokensIn,
        tokens_out: record.tokensOut,
        latency_json: record.latency ?? null,
        created_at: new Date(record.createdAt)
      },
      { upsert: true }
    )
  } catch (error) {
    log.warn(`Couldn't save an answer: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Updates a saved answer's latency_json (e.g. its first line rendered after it was saved). An
 * answer not saved yet is skipped: it is saved with its timeline when it finishes.
 */
export async function updateAnswerLatency(id: string, latency: LatencyJson): Promise<void> {
  if (!savedIds.has(current.id)) return
  const db = await getDb()
  if (!db) return
  try {
    await db
      .collection('answers')
      .updateOne({ _id: id as never }, { $set: { latency_json: latency } })
  } catch (error) {
    log.warn(
      `Couldn't save answer timings: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/** Marks the current session as ended (only if it was saved). */
/** Told when a session ends (the phone link's pairing token and devices expire). */
const endedListeners = new Set<() => void>()
export function onSessionEnded(listener: () => void): () => void {
  endedListeners.add(listener)
  return () => endedListeners.delete(listener)
}

export async function endCurrentSession(): Promise<void> {
  const session = current
  for (const listener of endedListeners) listener()
  const endedAt = Date.now()
  session.endedAt ??= endedAt
  await writeSegments(session, takePending())
  if (!savedIds.has(session.id)) return
  const db = await getDb()
  if (!db) return
  try {
    await db.collection('sessions').updateOne(
      { _id: session.id as never },
      {
        $set: {
          status: 'ended',
          ended_at: new Date(endedAt),
          duration_s: Math.round((endedAt - session.startedAt) / 1000)
        }
      }
    )
    log.info('Session ended')
  } catch (error) {
    log.warn(
      `Couldn't mark the session as ended: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}
