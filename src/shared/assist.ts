/** Answers shown in the overlay's Answer tab (main keeps the session history). */
import type { AnswerLength } from './answers'
import type { AttachmentInfo } from './attachments'
import type { CodingKind } from './coding'
import type { LlmLane } from './llmModels'
import type { QuestionType } from './questionType'

/** thinking: waiting for the first token · streaming: tokens arriving · then a final state. */
export type AnswerState = 'thinking' | 'streaming' | 'done' | 'cancelled' | 'error'

/** How an answer was started. */
export type AnswerSource =
  | 'assist' // Ctrl+Enter
  | 'ask' // typed in the Ask box
  | 'detected' // "Answer this" on a detected question
  | 'auto' // Auto Answer
  | 'action' // a quick action (Recap, Fact check, custom...)
  | 'screenshot' // Screenshot and ask (Ctrl+Shift+S)
  | 'regenerate'
  | 'shorter'
  | 'longer'
  | 'deeper'

/**
 * Where the answer came from (the footer's source tag): a prepared answer from the bank, a
 * quick draft (shown dimmed until the full answer replaces it), a normal answer, or a deeper one.
 */
export type AnswerKind = 'bank' | 'draft' | 'answer' | 'deep'

export interface AnswerEntry {
  id: string
  /** The detected (or typed) question; null if none was detected. */
  question: string | null
  text: string
  state: AnswerState
  error?: string | undefined
  /** Quick action name (e.g. "Recap"), shown instead of a question. */
  action?: string | undefined
  /** Screenshots and files sent with it (thumbnails in the answer panel). */
  attachments?: AttachmentInfo[] | undefined
  /** Answered with the Coding mode structure. */
  coding?: CodingKind | undefined
  /** Length setting used for this answer (Shorter/Longer step from it). */
  length: AnswerLength
  source: AnswerSource
  kind: AnswerKind
  createdAt: number
  /** Question end (or request) to first token, ms. */
  latencyMs?: number | undefined
  /** 👍 1 / 👎 -1 (saved for the voice profile). */
  rating?: 1 | -1 | undefined
  /** The model lane that wrote it (speed pipeline: drafts on fast, Deeper on quality). */
  lane?: LlmLane | undefined
  /**
   * A Deeper answer streaming under another one (coding / system design / Expert depth): shown
   * below its parent after a "Deeper" divider, not as its own history entry.
   */
  parentId?: string | undefined
}

/** `assist:event` payload (main -> overlay). */
export type AssistEvent =
  | { type: 'started'; entry: AnswerEntry }
  | { type: 'delta'; id: string; text: string }
  | { type: 'state'; id: string; state: AnswerState; error?: string | undefined }
  /** Details that arrive after the start: latency at the first token, a draft becoming final. */
  | {
      type: 'meta'
      id: string
      latencyMs?: number | undefined
      kind?: AnswerKind | undefined
      rating?: 1 | -1 | undefined
      /** A promoted draft takes the final wording of the question. */
      question?: string | undefined
    }
  /** A speculative draft was dropped (Them kept talking): take it off screen. */
  | { type: 'removed'; id: string }
  /** A new session started: the history is empty. */
  | { type: 'reset' }

export type LengthAdjust = 'shorter' | 'longer'
/**
 * Footer actions on an answer: a length step (Longer, Shorter: one sentence + 2 bullets),
 * Deeper (quality lane, under a divider) or Expand (2–3 more points appended to the same answer).
 */
export type RegenerateAdjust = LengthAdjust | 'deeper' | 'expand'

/** `assist:questionDetected` payload: a question Them asked (see questionDetector.ts). */
export interface DetectedQuestion {
  question: string
  /** heuristic: stage 1 rules · llm: confirmed and cleaned by the fast model. */
  source: 'heuristic' | 'llm'
  detectedAt: number
  /** What kind of question (the classifier's label). */
  type?: QuestionType | undefined
  /** It refers to something on screen: a screenshot would help. */
  needsScreen?: boolean | undefined
}

export const ANSWER_HISTORY_LIMIT = 50
/** Seconds of transcript sent with each Assist. */
export const ASSIST_WINDOW_SECONDS = 60
