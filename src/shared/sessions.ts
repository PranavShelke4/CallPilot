/** Sessions: what a session is, and the database status the settings page shows. */
import type { SessionMode } from './answers'

/** Filled in by the New session form. */
export interface SessionSetup {
  title: string
  mode: SessionMode
  /** Company the conversation is with (interviewer's company, prospect, client). */
  company: string
  /** Role / job description (interviews) or context for the conversation. */
  role: string
  language: string
  /** LLM model id for the selected provider ('' = its default). */
  model: string
}

/** The current session, as the overlay and settings see it. */
export interface SessionInfo {
  id: string
  title: string
  mode: SessionMode
  /** ISO time the session started. */
  startedAt: string
  /** ISO time the user ended it (End), or null while it's open. */
  endedAt: string | null
  /** Names of documents attached to this session. */
  documents: string[]
}

export type DbStatus =
  | { state: 'not-configured' }
  | { state: 'connecting' }
  | { state: 'connected'; schemaVersion: number }
  | { state: 'error'; message: string }

/** Session documents attached in the New session form (main parses them). */
export interface SessionFile {
  name: string
  data: Uint8Array
}

export const MAX_SESSION_FILES = 10
export const MAX_SESSION_FILE_BYTES = 20 * 1024 * 1024

/** A row in the Sessions list. */
export interface SessionSummary {
  id: string
  title: string
  mode: SessionMode
  company: string
  /** ISO time. */
  createdAt: string
  durationS: number | null
  hasNotes: boolean
}

/** Everything about one past session (Sessions > detail, export). */
export interface SessionDetail extends SessionSummary {
  role: string
  language: string
  model: string
  notes: string | null
  documents: string[]
  segments: { speaker: 'them' | 'me'; text: string; startMs: number }[]
  answers: {
    /** Set for saved answers (the Report edits them by id). */
    id?: string | undefined
    question: string
    answer: string
    model: string
    createdAt: string
    /** Rewritten by the user in the Report. */
    edited?: boolean | undefined
    /** Saved to the answer bank (its entry id). */
    bankId?: string | undefined
  }[]
}

/** Result of ending a session. */
export interface SessionEndResult {
  /** The ended session's id. */
  id: string
  notes: string | null
  /** Notes were saved to the database. */
  saved: boolean
  /** Why there are no notes (nothing was said, notes failed, no LLM key). */
  problem?: string | undefined
}
