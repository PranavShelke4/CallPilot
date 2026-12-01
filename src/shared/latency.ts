/** Latency diagnostics shared by main and Settings › Speed › Diagnostics. */

/** One answer's timeline: wall-clock ms since epoch, except bank_ms (a duration). */
export interface LatencyJson {
  speech_end: number | null
  eager_eot: number | null
  eot: number | null
  bank_ms: number | null
  llm_start: number | null
  first_token: number | null
  first_line_rendered: number | null
  done: number | null
}

export const LATENCY_STAGES = ['turn', 'bank', 'provider', 'render', 'firstLine', 'full'] as const
export type LatencyStage = (typeof LATENCY_STAGES)[number]

export const STAGE_LABELS: Record<LatencyStage, { label: string; detail: string }> = {
  turn: { label: 'End of turn', detail: 'speech end → end of turn detected' },
  bank: { label: 'Answer bank', detail: 'bank lookup' },
  provider: { label: 'AI first token', detail: 'request → first token' },
  render: { label: 'On screen', detail: 'first token → first line painted' },
  firstLine: { label: 'First line ⚡', detail: 'speech end → first line on screen' },
  full: { label: 'Full answer', detail: 'speech end → done' }
}

export interface StageStat {
  stage: LatencyStage
  count: number
  p50: number
  p95: number
}

export interface WarmTtft {
  provider: string
  /** Display name, e.g. "Groq". */
  label: string
  model: string
  ttftMs: number
  /** Which lane uses it now, if any. */
  lane: 'quality' | 'fast' | null
  measuredAt: number
}

export interface LatencyDiagnostics {
  /** Answers the stats cover (the last 50). */
  answers: number
  stages: StageStat[]
  /** ⚡ per answer, oldest first (the history chart). */
  badges: number[]
  warm: WarmTtft[]
  tips: string[]
}
