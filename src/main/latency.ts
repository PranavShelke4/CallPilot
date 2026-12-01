/**
 * Latency marks: high-resolution timestamps (performance.now() in main) for the steps between
 * "the question ended" and "the first answer token is on screen".
 *
 *   markAt('speech_end', sessionId, wallMs)      Them's last word ended (turn-detecting STT)
 *   mark('eot_received', sessionId)              the provider's end-of-turn arrived
 *   mark('llm_start', sessionId, requestId)       an LLM request was sent (every request)
 *   mark('llm_first_token', sessionId, requestId) its first token arrived (every request)
 *   mark('question_final', sessionId)            speech-to-text delivered Them's final text
 *   mark('question_detected', sessionId)         the detector decided it's a question
 *   mark('answer_started', sessionId, answerId)  an answer request began
 *   mark('first_token', sessionId, answerId)     the provider's first token reached main
 *   mark('answer_done', sessionId, answerId)     the answer finished (or failed / stopped)
 *
 * Marks without an answer id are linked to the next answer of the same session. The last
 * MAX_MARKS are kept in memory; `answerTimings()` and `latencySummary()` read them.
 */
import { createLogger } from './logger'

const log = createLogger('latency')

export const MARK_EVENTS = [
  'speech_end',
  'eot_received',
  'question_final',
  'question_detected',
  'answer_started',
  'llm_start',
  'llm_first_token',
  'first_token',
  'answer_done'
] as const
export type MarkEvent = (typeof MARK_EVENTS)[number]

export interface Mark {
  event: MarkEvent
  sessionId: string
  answerId: string | null
  /** performance.now() in the main process (ms, monotonic). */
  t: number
}

export const MAX_MARKS = 5000

let marks: Mark[] = []
let now: () => number = () => performance.now()
/** Pre-answer marks per session, waiting for the answer they lead to. */
const pending = new Map<string, Partial<Record<MarkEvent, number>>>()
const byAnswer = new Map<string, Partial<Record<MarkEvent, number>>>()

/** Records `event` now. Cheap enough to call on every hot path. */
export function mark(event: MarkEvent, sessionId: string, answerId?: string | null): Mark {
  return record(event, sessionId, answerId ?? null, now())
}

/** Records `event` at wall-clock time `wallMs` (ms since epoch), e.g. when a word ended. */
export function markAt(event: MarkEvent, sessionId: string, wallMs: number): Mark {
  return record(event, sessionId, null, now() - Math.max(0, Date.now() - wallMs))
}

function record(event: MarkEvent, sessionId: string, answerId: string | null, t: number): Mark {
  const m: Mark = { event, sessionId, answerId, t }
  marks.push(m)
  if (marks.length > MAX_MARKS) marks = marks.slice(-MAX_MARKS / 2)

  if (!m.answerId) {
    const p = pending.get(sessionId) ?? {}
    if (event === 'speech_end') {
      // A newer turn: marks from the previous one no longer apply.
      delete p.eot_received
      delete p.question_final
      delete p.question_detected
    }
    if (event === 'question_final') delete p.question_detected // a newer question
    p[event] = m.t
    pending.set(sessionId, p)
    return m
  }
  let timings = byAnswer.get(m.answerId)
  if (!timings) {
    // The answer's first mark picks up the question marks that led to it.
    timings = { ...(pending.get(sessionId) ?? {}) }
    pending.delete(sessionId)
    byAnswer.set(m.answerId, timings)
    if (byAnswer.size > 500) byAnswer.delete(byAnswer.keys().next().value as string)
  }
  if (timings[event] === undefined) timings[event] = m.t
  if (event === 'answer_done') logAnswer(m.answerId, timings)
  return m
}

/** The first time each step happened for an answer (ms, main-process clock). */
export function answerTimings(answerId: string): Partial<Record<MarkEvent, number>> | null {
  const t = byAnswer.get(answerId)
  return t ? { ...t } : null
}

/** Milliseconds between two steps of one answer, or null if either is missing. */
export function between(answerId: string, from: MarkEvent, to: MarkEvent): number | null {
  const t = byAnswer.get(answerId)
  const a = t?.[from]
  const b = t?.[to]
  return a === undefined || b === undefined ? null : b - a
}

export interface LatencyStat {
  count: number
  p50: number
  p95: number
}

/** p50/p95 per step pair over the answers recorded so far. */
export function latencySummary(): Record<string, LatencyStat> {
  const pairs: [MarkEvent, MarkEvent][] = [
    ['question_final', 'question_detected'],
    ['question_detected', 'answer_started'],
    ['answer_started', 'first_token'],
    ['llm_start', 'llm_first_token'],
    ['question_final', 'first_token'],
    ['speech_end', 'eot_received'],
    ['eot_received', 'question_detected'],
    ['speech_end', 'first_token']
  ]
  const out: Record<string, LatencyStat> = {}
  for (const [from, to] of pairs) {
    const values = [...byAnswer.keys()]
      .map((id) => between(id, from, to))
      .filter((v): v is number => v !== null)
    if (values.length) {
      out[`${from} → ${to}`] = {
        count: values.length,
        p50: quantile(values, 0.5),
        p95: quantile(values, 0.95)
      }
    }
  }
  return out
}

/** Every mark still in memory (oldest first). */
export function allMarks(): readonly Mark[] {
  return marks
}

export function clearMarks(): void {
  marks = []
  pending.clear()
  byAnswer.clear()
}

/** A mark's time (performance clock) as wall-clock ms since epoch. */
export function markToEpoch(t: number): number {
  return Math.round(Date.now() - (now() - t))
}

/** Tests: replace the clock. */
export function setClock(fn: () => number): void {
  now = fn
}

function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b)
  const i = (s.length - 1) * q
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return Math.round((s[lo]! + (s[hi]! - s[lo]!) * (i - lo)) * 10) / 10
}

function logAnswer(answerId: string, t: Partial<Record<MarkEvent, number>>): void {
  const step = (a: MarkEvent, b: MarkEvent) =>
    t[a] !== undefined && t[b] !== undefined ? `${Math.round(t[b]! - t[a]!)}ms` : '-'
  log.debug(
    `answer ${answerId.slice(0, 8)}: final→detected ${step('question_final', 'question_detected')}, ` +
      `detected→started ${step('question_detected', 'answer_started')}, ` +
      `started→first token ${step('answer_started', 'first_token')}, ` +
      `final→first token ${step('question_final', 'first_token')}, ` +
      `speech end→eot ${step('speech_end', 'eot_received')}, ` +
      `speech end→first token ${step('speech_end', 'first_token')}`
  )
}

export interface AnswerLatency {
  answerId: string
  /** End of question (or request) to first token, ms. */
  totalMs: number
  /** Request to first token (the AI provider), ms. */
  providerMs: number | null
}

/** The latest answers' latencies, oldest first (Settings > Speed). */
export function recentLatencies(limit = 30): AnswerLatency[] {
  const rows: AnswerLatency[] = []
  for (const [answerId, t] of byAnswer) {
    if (t.first_token === undefined || t.answer_started === undefined) continue
    const from =
      t.question_final !== undefined && t.answer_started - t.question_final < 15_000
        ? t.question_final
        : t.answer_started
    rows.push({
      answerId,
      totalMs: Math.round(t.first_token - from),
      providerMs: Math.round(t.first_token - t.answer_started)
    })
  }
  return rows.slice(-limit)
}
