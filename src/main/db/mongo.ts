/**
 * MongoDB (Atlas or local) for session history. The connection string is a secret: it lives
 * in the encrypted keystore (Settings > API keys > MongoDB) and only main reads it.
 *
 * Connects lazily on first use and runs migrations once per connection. If no connection
 * string is saved, or the server can't be reached, the app keeps working without saving
 * (getDb() returns null; it retries after a short pause).
 */
import { app } from 'electron'
import { MongoClient, type Db } from 'mongodb'
import type { DbStatus } from '@shared/sessions'
import { getApiKey } from '../keys'
import { createLogger } from '../logger'

const log = createLogger('db')

const RETRY_AFTER_MS = 30_000
const CONNECT_TIMEOUT_MS = 8000

/** Database name; dev only: CALLPILOT_DB_NAME=... keeps test data apart. */
function dbName(): string {
  const override = app.isPackaged ? undefined : process.env['CALLPILOT_DB_NAME']
  return override || 'callpilot'
}

interface Migration {
  version: number
  description: string
  up(db: Db): Promise<void>
}

/** Append-only: never edit a shipped migration, add a new one. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: 'collections and indexes',
    async up(db) {
      const existing = new Set(
        (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
      )
      for (const name of ['sessions', 'transcript_segments', 'answers', 'documents', 'chunks']) {
        if (!existing.has(name)) await db.createCollection(name)
      }
      await db.collection('sessions').createIndex({ created_at: -1 })
      await db.collection('transcript_segments').createIndex({ session_id: 1, start_ms: 1 })
      await db.collection('answers').createIndex({ session_id: 1, created_at: 1 })
      await db.collection('documents').createIndex({ session_id: 1 })
      await db.collection('chunks').createIndex({ document_id: 1 })
    }
  },
  {
    version: 2,
    description: 'planned sessions (type, status, schedule, JD), resumes, prep items',
    async up(db) {
      const existing = new Set(
        (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
      )
      for (const name of ['resumes', 'prep_items']) {
        if (!existing.has(name)) await db.createCollection(name)
      }
      // Sessions from before v2 already happened: they're "ended", interviews or regular.
      const sessions = db.collection('sessions')
      await sessions.updateMany({ status: { $exists: false } }, [
        {
          $set: {
            status: 'ended',
            type: { $cond: [{ $eq: ['$mode', 'interview'] }, 'interview', 'regular'] },
            round: '',
            company_domain: '',
            interviewer: null,
            resume_id: null,
            jd_text: '',
            jd: null,
            instructions: '',
            style: null,
            scheduled_at: null,
            started_at: '$created_at',
            ended_at: { $ifNull: ['$ended_at', '$created_at'] }
          }
        }
      ])
      await sessions.createIndex({ status: 1, scheduled_at: 1 })
      await sessions.createIndex({ type: 1, created_at: -1 })
      await db.collection('resumes').createIndex({ last_used_at: -1 })
      await db.collection('prep_items').createIndex({ session_id: 1, kind: 1 })
    }
  },
  {
    version: 3,
    description: 'transcript turns: turn_index, speech_end_ms, eot_received_ms',
    async up(db) {
      // Lines saved before turns existed have no turn data.
      await db
        .collection('transcript_segments')
        .updateMany(
          { turn_index: { $exists: false } },
          { $set: { turn_index: null, speech_end_ms: null, eot_received_ms: null } }
        )
      await db.collection('transcript_segments').createIndex({ session_id: 1, turn_index: 1 })
    }
  },
  {
    version: 4,
    description: 'answers: latency_json (per-answer timeline)',
    async up(db) {
      // Answers saved before timelines existed have none.
      await db
        .collection('answers')
        .updateMany({ latency_json: { $exists: false } }, { $set: { latency_json: null } })
    }
  },
  {
    version: 5,
    description: 'answer_bank (answers saved from the Session Report); sessions.report',
    async up(db) {
      await db.collection('answer_bank').createIndex({ created_at: -1 })
      await db.collection('answer_bank').createIndex({ answer_id: 1 })
    }
  }
]

/** Applies migrations newer than the stored schema version, in order. */
export async function runMigrations(db: Db, migrations: Migration[] = MIGRATIONS): Promise<number> {
  const meta = db.collection<{ _id: string; version: number; updated_at: Date }>('migrations')
  let version = (await meta.findOne({ _id: 'schema' }))?.version ?? 0
  for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
    if (migration.version <= version) continue
    log.info(`Migrating database to v${migration.version}: ${migration.description}`)
    await migration.up(db)
    version = migration.version
    await meta.updateOne(
      { _id: 'schema' },
      { $set: { version, updated_at: new Date() } },
      { upsert: true }
    )
  }
  return version
}

let client: MongoClient | null = null
let db: Db | null = null
let usingUri: string | null = null
let connecting: Promise<Db | null> | null = null
let lastFailureAt = 0
let status: DbStatus = { state: 'not-configured' }

export function getDbStatus(): DbStatus {
  if (!getApiKey('mongodb')) return { state: 'not-configured' }
  return status
}

function clientFor(uri: string): MongoClient {
  return new MongoClient(uri, {
    appName: 'CallPilot',
    serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
    connectTimeoutMS: CONNECT_TIMEOUT_MS
  })
}

/** Readable reason, without echoing the connection string (it contains the password). */
function describe(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (/authentication failed|bad auth/i.test(text))
    return 'MongoDB rejected the username or password'
  if (/ENOTFOUND|querySrv|getaddrinfo/i.test(text))
    return "Couldn't find the MongoDB server (check the cluster address and your internet connection)"
  if (/timed out|Server selection/i.test(text))
    return "Couldn't reach MongoDB (check your internet connection and the Atlas IP access list)"
  if (/Invalid scheme|URI/i.test(text)) return 'That is not a valid MongoDB connection string'
  return 'MongoDB connection failed'
}

/** The database, or null when it isn't configured or reachable right now. */
export async function getDb(): Promise<Db | null> {
  const uri = getApiKey('mongodb')
  if (!uri) {
    status = { state: 'not-configured' }
    return null
  }
  if (db && uri === usingUri) return db
  if (connecting) return connecting
  if (uri === usingUri && Date.now() - lastFailureAt < RETRY_AFTER_MS) return null

  connecting = (async () => {
    await closeDb()
    status = { state: 'connecting' }
    usingUri = uri
    const next = clientFor(uri)
    try {
      await next.connect()
      const database = next.db(dbName())
      const version = await runMigrations(database)
      client = next
      db = database
      status = { state: 'connected', schemaVersion: version }
      log.info(`Connected to MongoDB (schema v${version})`)
      return database
    } catch (error) {
      lastFailureAt = Date.now()
      status = { state: 'error', message: describe(error) }
      log.warn(`MongoDB: ${describe(error)}`)
      await next.close().catch(() => {})
      return null
    } finally {
      connecting = null
    }
  })()
  return connecting
}

export async function closeDb(): Promise<void> {
  const current = client
  client = null
  db = null
  if (current) await current.close().catch(() => {})
}

/** Connection test for Settings > API keys (connect + ping, nothing written). */
export async function pingMongo(uri: string): Promise<{ ok: boolean; message: string }> {
  const test = clientFor(uri)
  try {
    await test.connect()
    await test.db(dbName()).command({ ping: 1 })
    return { ok: true, message: 'Connected to MongoDB.' }
  } catch (error) {
    return { ok: false, message: describe(error) }
  } finally {
    await test.close().catch(() => {})
  }
}

/** Dev only (test harnesses): drops the database if it is a test one (never "callpilot"). */
export async function dropTestDatabase(): Promise<boolean> {
  const name = dbName()
  if (app.isPackaged || name === 'callpilot') return false
  const db = await getDb()
  if (!db) return false
  await db.dropDatabase()
  return true
}
