/**
 * Per-answer latency timeline (SPEC B5 "Always measure"): wall-clock times (ms since epoch) of
 * each step of one answer, stored with the answer as latency_json.
 *
 *   speech_end           Them's last word ended (speech-to-text word timings)
 *   eager_eot            the early end-of-turn signal arrived (a draft may start here)
 *   eot                  the end of turn arrived
 *   bank_ms              how long the answer-bank lookup took (a duration, ms)
 *   llm_start            the LLM request was sent
 *   first_token          its first token arrived
 *   first_line_rendered  the answer's first line was painted in the overlay
 *   done                 the answer finished (or was stopped)
 *
 * Steps that don't apply stay null (a bank answer has no LLM; a typed question has no turn).
 * Fields are filled from several places as they happen; the first value of each wins, except
 * speech_end / eot, which the final end of turn may correct.
 */
import type { LatencyJson } from '@shared/latency'

export type { LatencyJson } from '@shared/latency'

export const EMPTY_LATENCY: LatencyJson = {
  speech_end: null,
  eager_eot: null,
  eot: null,
  bank_ms: null,
  llm_start: null,
  first_token: null,
  first_line_rendered: null,
  done: null
}

/** Fields the final end of turn may overwrite (an eager turn's speech end was tentative). */
const CORRECTABLE = new Set<keyof LatencyJson>(['speech_end', 'eot'])

/** Answers kept in memory (Diagnostics reads the last 50). */
export const TIMELINE_LIMIT = 200

export interface TimelineRow {
  id: string
  /** When the answer started (the badge's fallback start for answers without a turn). */
  startedAt: number
  latency: LatencyJson
}

/**
 * The ⚡ badge: first line on screen − speech end (or, for answers without a turn, − the
 * request). Null until the first line has rendered.
 */
export function badgeMs(row: Pick<TimelineRow, 'startedAt' | 'latency'>): number | null {
  const { first_line_rendered, speech_end } = row.latency
  if (first_line_rendered === null) return null
  return Math.max(0, Math.round(first_line_rendered - (speech_end ?? row.startedAt)))
}

export class LatencyTimeline {
  private rows = new Map<string, TimelineRow>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Starts tracking an answer (idempotent). */
  start(id: string, startedAt = this.now()): TimelineRow {
    let row = this.rows.get(id)
    if (!row) {
      row = { id, startedAt, latency: { ...EMPTY_LATENCY } }
      this.rows.set(id, row)
      while (this.rows.size > TIMELINE_LIMIT) {
        this.rows.delete(this.rows.keys().next().value as string)
      }
    }
    return row
  }

  /**
   * Fills fields; returns true if anything changed. A field already set keeps its first value,
   * unless `correct` is set and the field is speech_end / eot (the final end of turn).
   */
  patch(id: string, values: Partial<LatencyJson>, options: { correct?: boolean } = {}): boolean {
    const row = this.rows.get(id) ?? this.start(id)
    let changed = false
    for (const [key, value] of Object.entries(values) as [keyof LatencyJson, number | null][]) {
      if (value === null || value === undefined || !Number.isFinite(value)) continue
      const current = row.latency[key]
      if (current !== null && !(options.correct && CORRECTABLE.has(key))) continue
      if (current === value) continue
      row.latency[key] = Math.round(value)
      changed = true
    }
    return changed
  }

  has(id: string): boolean {
    return this.rows.has(id)
  }

  /** A dropped draft: it never answered, so it isn't counted. */
  delete(id: string): void {
    this.rows.delete(id)
  }

  get(id: string): TimelineRow | undefined {
    const row = this.rows.get(id)
    return row ? { ...row, latency: { ...row.latency } } : undefined
  }

  /** The last `limit` answers that finished, oldest first. */
  recent(limit = 50): TimelineRow[] {
    return [...this.rows.values()]
      .filter((r) => r.latency.done !== null || r.latency.first_line_rendered !== null)
      .slice(-limit)
      .map((r) => ({ ...r, latency: { ...r.latency } }))
  }

  clear(): void {
    this.rows.clear()
  }
}

/** The app's timeline (main process). */
export const timeline = new LatencyTimeline()
