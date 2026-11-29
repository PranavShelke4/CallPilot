/** Answers shown in the overlay's Answer tab (main keeps the session history). */
import type { AnswerLength } from './answers'

/** thinking: waiting for the first token · streaming: tokens arriving · then a final state. */
export type AnswerState = 'thinking' | 'streaming' | 'done' | 'cancelled' | 'error'

/** How an answer was started. */
export type AnswerSource =
  | 'assist' // Ctrl+Enter
  | 'ask' // typed in the Ask box
  | 'detected' // "Answer this" on a detected question
  | 'auto' // Auto Answer
  | 'regenerate'
  | 'shorter'
  | 'longer'

export interface AnswerEntry {
  id: string
  /** The detected (or typed) question; null if none was detected. */
  question: string | null
  text: string
  state: AnswerState
  error?: string | undefined
  /** Length setting used for this answer (Shorter/Longer step from it). */
  length: AnswerLength
  source: AnswerSource
  createdAt: number
}

/** `assist:event` payload (main -> overlay). */
export type AssistEvent =
  | { type: 'started'; entry: AnswerEntry }
  | { type: 'delta'; id: string; text: string }
  | { type: 'state'; id: string; state: AnswerState; error?: string | undefined }
  /** A new session started: the history is empty. */
  | { type: 'reset' }

export type LengthAdjust = 'shorter' | 'longer'

/** `assist:questionDetected` payload: a question Them asked (see questionDetector.ts). */
export interface DetectedQuestion {
  question: string
  /** heuristic: stage 1 rules · llm: confirmed and cleaned by the fast model. */
  source: 'heuristic' | 'llm'
  detectedAt: number
}

export const ANSWER_HISTORY_LIMIT = 50
/** Seconds of transcript sent with each Assist. */
export const ASSIST_WINDOW_SECONDS = 60
