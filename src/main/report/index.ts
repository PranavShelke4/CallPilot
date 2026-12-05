/**
 * The Session Report: made in the background when a session ends (or on demand for an older
 * one), saved on the session row, and announced to the windows with report:changed. Also the
 * answer bank (Save to answer bank) and HubSpot sync for sales sessions.
 */
import { randomUUID } from 'node:crypto'
import { BrowserWindow, net } from 'electron'
import { IpcChannels } from '@shared/ipc'
import { effectiveModel } from '@shared/llmModels'
import type { HubSpotSyncInfo, ReportBundle, SessionReport } from '@shared/report'
import { canSyncHubSpot } from '@shared/report'
import type { SessionDetail } from '@shared/sessions'
import { getDb } from '../db/mongo'
import { sendEvent } from '../ipc/events'
import { getApiKey } from '../keys'
import { completeLlm } from '../llm'
import { createLogger } from '../logger'
import { embeddingProblem, embedTexts } from '../rag/embeddings'
import { getReportFields, getSessionDetail, saveHubSpotSync, saveReport } from '../sessions/history'
import { getSettings } from '../settings'
import { MAX_BANK_ENTRIES, StoredAnswerBank, type BankEntry } from './answerBank'
import { HubSpotClient, HubSpotError, syncToHubSpot, type HubSpotTarget } from './hubspot'
import {
  buildReportMessages,
  parseReport,
  REPORT_MAX_TOKENS,
  REPORT_SCHEMA,
  reportMarkdown,
  reportSystem,
  type ReportInput
} from './prompt'

const log = createLogger('report')

export interface ReportResult {
  report: SessionReport | null
  /** Saved to the database. */
  saved: boolean
  problem?: string | undefined
}

const pending = new Map<string, Promise<ReportResult>>()
const errors = new Map<string, string>()
/** Reports kept in memory (no database: the window still shows the last one). */
const memory = new Map<string, SessionReport>()
/** The session that just ended, for the Report window when there's no database. */
let lastEnded: SessionDetail | null = null

function announce(sessionId: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.ReportChanged, { sessionId })
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** "Them: …" / "Me: …" lines from a saved session. */
export function transcriptOf(detail: Pick<SessionDetail, 'segments'>): string {
  return detail.segments
    .filter((s) => s.text.trim())
    .map((s) => `${s.speaker === 'me' ? 'Me' : 'Them'}: ${s.text.trim()}`)
    .join('\n')
}

function inputOf(detail: SessionDetail): ReportInput {
  return {
    title: detail.title,
    mode: detail.mode,
    company: detail.company,
    role: detail.role,
    startedAt: detail.createdAt,
    transcript: transcriptOf(detail),
    answers: detail.answers.map((a) => ({ question: a.question, answer: a.answer }))
  }
}

/** Remembers the session that just ended (shown when it can't be loaded from the database). */
export function rememberEndedSession(detail: SessionDetail): void {
  lastEnded = detail
}

async function loadDetail(id: string): Promise<{ detail: SessionDetail; saved: boolean }> {
  try {
    return { detail: await getSessionDetail(id), saved: true }
  } catch (error) {
    if (lastEnded?.id === id) return { detail: lastEnded, saved: false }
    throw error
  }
}

export async function getReportBundle(id: string): Promise<ReportBundle> {
  const { detail, saved } = await loadDetail(id)
  const fields = saved
    ? await getReportFields(id).catch(() => ({ report: null, hubspot: null }))
    : { report: null, hubspot: null }
  const report = fields.report ?? memory.get(id) ?? null
  const status = pending.has(id)
    ? 'generating'
    : report
      ? 'ready'
      : errors.has(id)
        ? 'error'
        : 'none'
  return {
    detail,
    status,
    report,
    error: errors.get(id) ?? null,
    hubspot: fields.hubspot,
    saved
  }
}

/**
 * Makes the report (in the background; report:changed when it's done or failed). `input`
 * comes from the live session at End; otherwise it's built from the saved session.
 */
export function generateReport(id: string, input?: ReportInput): Promise<ReportResult> {
  const running = pending.get(id)
  if (running) return running
  errors.delete(id)
  const job = (async () => {
    const source = input ?? inputOf((await loadDetail(id)).detail)
    if (!source.transcript.trim() && !source.answers.length) {
      throw new Error('Nothing was said in that session, so there’s nothing to report.')
    }
    const s = getSettings()
    const model = effectiveModel(s.llmProvider, s.llmModel)
    const reply = await completeLlm({
      system: reportSystem(source.mode),
      messages: buildReportMessages(source),
      model,
      maxTokens: REPORT_MAX_TOKENS,
      json: { name: 'session_report', schema: REPORT_SCHEMA },
      timeoutMs: 180_000
    })
    const report = parseReport(reply, model)
    memory.set(id, report)
    const saved = await saveReport(id, report, reportMarkdown(report, source.mode)).catch(
      () => false
    )
    log.info(`Session report written${saved ? ' and saved' : ' (not saved)'}`)
    return { report, saved }
  })()
    .catch((error: unknown): ReportResult => {
      errors.set(id, message(error))
      log.warn(`Session report failed: ${message(error)}`)
      return { report: null, saved: false, problem: message(error) }
    })
    .finally(() => {
      pending.delete(id)
      announce(id)
    })
  pending.set(id, job)
  announce(id)
  return job
}

// --- Answer bank -----------------------------------------------------------------------------

async function loadBank(): Promise<BankEntry[]> {
  const db = await getDb()
  if (!db) return []
  const rows = await db
    .collection('answer_bank')
    .find({})
    .sort({ created_at: -1 })
    .limit(MAX_BANK_ENTRIES)
    .toArray()
  return rows.map((r) => ({
    id: String(r['_id']),
    question: String(r['question'] ?? ''),
    answer: String(r['answer'] ?? ''),
    embedding: Array.isArray(r['embedding']) ? (r['embedding'] as number[]) : null,
    embedModel: String(r['embed_model'] ?? '')
  }))
}

/** The bank the speed pipeline matches questions against. */
export const answerBank = new StoredAnswerBank({
  load: loadBank,
  canEmbed: () => embeddingProblem() === null,
  embed: async (question, signal) => {
    const { model, vectors } = await embedTexts([question], 'query', signal)
    return { model, vector: vectors[0]! }
  },
  threshold: () => getSettings().answerBankThreshold
})

async function requireDb() {
  const db = await getDb()
  if (!db) throw new Error('The answer bank needs a MongoDB connection (Settings > API keys).')
  return db
}

/** Saves a saved answer (as it is now, edits included) into the answer bank. */
export async function saveAnswerToBank(answerId: string): Promise<{ bankId: string }> {
  const db = await requireDb()
  const row = await db.collection('answers').findOne({ _id: answerId as never })
  if (!row) throw new Error('That answer is no longer saved.')
  if (typeof row['bank_id'] === 'string') return { bankId: row['bank_id'] }
  const question = String(row['question'] ?? '').trim()
  const answer = String(row['answer'] ?? '').trim()
  if (!question) throw new Error('This answer has no question, so it can’t be matched later.')
  if (!answer) throw new Error('This answer is empty.')
  let embedding: number[] | null = null
  let embedModel = ''
  if (embeddingProblem() === null) {
    try {
      const { model, vectors } = await embedTexts(
        [question],
        'document',
        AbortSignal.timeout(15_000)
      )
      embedding = Array.from(vectors[0]!)
      embedModel = model
    } catch (error) {
      log.warn(`Answer bank: no embedding (${message(error)}); text matching only`)
    }
  }
  const bankId = randomUUID()
  await db.collection('answer_bank').insertOne({
    _id: bankId as never,
    question,
    answer,
    session_id: String(row['session_id'] ?? ''),
    answer_id: answerId,
    embedding,
    embed_model: embedModel,
    created_at: new Date()
  })
  await db
    .collection('answers')
    .updateOne({ _id: answerId as never }, { $set: { bank_id: bankId } })
  answerBank.invalidate()
  return { bankId }
}

export async function removeAnswerFromBank(answerId: string): Promise<void> {
  const db = await requireDb()
  const row = await db.collection('answers').findOne({ _id: answerId as never })
  const bankId = row?.['bank_id']
  if (typeof bankId === 'string') {
    await db.collection('answer_bank').deleteOne({ _id: bankId as never })
  }
  await db.collection('answers').updateOne({ _id: answerId as never }, { $unset: { bank_id: '' } })
  answerBank.invalidate()
}

/** An answer in the bank was edited in the Report: the bank gets the new text. */
export async function bankAnswerEdited(answerId: string, answer: string): Promise<void> {
  const db = await getDb()
  if (!db) return
  const result = await db
    .collection('answer_bank')
    .updateOne({ answer_id: answerId }, { $set: { answer, updated_at: new Date() } })
  if (result.matchedCount) answerBank.invalidate()
}

// --- HubSpot ---------------------------------------------------------------------------------

export async function syncReportToHubSpot(
  id: string,
  target: HubSpotTarget,
  force: boolean
): Promise<HubSpotSyncInfo> {
  const token = getApiKey('hubspot')
  if (!token) throw new Error('Add a HubSpot private-app token in Settings > API keys first.')
  const detail = await getSessionDetail(id)
  if (!canSyncHubSpot(detail.mode)) throw new Error('HubSpot sync is for sales sessions.')
  const { report, hubspot } = await getReportFields(id)
  if (!report) throw new Error('The report isn’t ready yet.')
  if (hubspot && !force) {
    throw new Error('This session was already synced to HubSpot. Use Sync again to add it again.')
  }
  const client = new HubSpotClient(token, (url, init) => net.fetch(url, init))
  try {
    const info = await syncToHubSpot(client, target, {
      title: detail.title,
      startedAt: detail.createdAt,
      report
    })
    await saveHubSpotSync(id, info)
    log.info(`Synced to HubSpot: a note and ${info.taskIds.length} task(s)`)
    announce(id)
    return info
  } catch (error) {
    if (error instanceof HubSpotError) throw error
    throw new Error(`Couldn’t reach HubSpot: ${message(error)}`, { cause: error })
  }
}
