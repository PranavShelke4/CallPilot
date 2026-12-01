/**
 * Settings › Speed › Diagnostics: p50 / p95 per stage over the last 50 answers, providers' warm
 * time to first token, and tips. Pure functions over the timeline rows.
 */
import {
  LATENCY_STAGES,
  type LatencyJson,
  type LatencyStage,
  type StageStat,
  type WarmTtft
} from '@shared/latency'
import { badgeMs, type TimelineRow } from './timeline'

/** The fast-lane suggestion: the last answers' median ⚡ above this... */
export const SLOW_P50_MS = 1500
/** ...over this many answers. */
export const SLOW_WINDOW = 5
/** A provider this many times faster than the fast lane gets a tip. */
export const TIP_SPEEDUP = 1.5

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  const i = (s.length - 1) * q
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return Math.round(s[lo]! + (s[hi]! - s[lo]!) * (i - lo))
}

const span = (a: number | null, b: number | null) =>
  a === null || b === null || b < a ? null : b - a

/** One answer's duration for a stage, or null when the stage doesn't apply. */
export function stageMs(row: TimelineRow, stage: LatencyStage): number | null {
  const t: LatencyJson = row.latency
  switch (stage) {
    case 'turn':
      return span(t.speech_end, t.eot)
    case 'bank':
      return t.bank_ms
    case 'provider':
      return span(t.llm_start, t.first_token)
    case 'render':
      return span(t.first_token, t.first_line_rendered)
    case 'firstLine':
      return badgeMs(row)
    case 'full':
      return span(t.speech_end ?? row.startedAt, t.done)
  }
}

export function stageStats(rows: readonly TimelineRow[]): StageStat[] {
  return LATENCY_STAGES.map((stage) => {
    const values = rows.map((r) => stageMs(r, stage)).filter((v): v is number => v !== null)
    return { stage, count: values.length, p50: quantile(values, 0.5), p95: quantile(values, 0.95) }
  })
}

const times = (a: number, b: number) => {
  const x = a / b
  return x >= 10 ? Math.round(x).toString() : x.toFixed(1).replace(/\.0$/, '')
}

/**
 * Tips from what was measured: a provider whose warm time to first token beats the fast lane's
 * by TIP_SPEEDUP or more, and slow turn detection.
 */
export function speedTips(input: {
  warm: readonly WarmTtft[]
  stages: readonly StageStat[]
  /** The speech-to-text provider detects turns itself (Flux). */
  modelTurnDetection: boolean
}): string[] {
  const tips: string[] = []
  const fast = input.warm.find((w) => w.lane === 'fast')
  if (fast) {
    const best = input.warm
      .filter((w) => w.lane !== 'fast' && w.provider !== fast.provider && w.ttftMs > 0)
      .sort((a, b) => a.ttftMs - b.ttftMs)[0]
    if (best && fast.ttftMs / best.ttftMs >= TIP_SPEEDUP) {
      tips.push(
        `${best.label} TTFT ${times(fast.ttftMs, best.ttftMs)}× faster than your current fast lane ` +
          `(${best.ttftMs} ms vs ${fast.label} ${fast.ttftMs} ms). Switch it in Settings › AI & Answers.`
      )
    }
  }
  const turn = input.stages.find((s) => s.stage === 'turn')
  if (turn && turn.count >= 3 && turn.p50 > 600 && !input.modelTurnDetection) {
    tips.push(
      `Ending a turn takes ${turn.p50} ms (p50). Deepgram Flux detects the end of a turn from the ` +
        'speech itself, usually in about 300 ms (Settings › Transcription).'
    )
  }
  const bank = input.stages.find((s) => s.stage === 'bank')
  if (bank && bank.count >= 3 && bank.p95 > 60) {
    tips.push(`The answer bank lookup is slow (p95 ${bank.p95} ms; the target is 60 ms).`)
  }
  return tips
}

/**
 * Whether to suggest a faster fast lane (once): the median ⚡ of the last SLOW_WINDOW answers is
 * above SLOW_P50_MS.
 */
export function shouldSuggestFastLane(badges: readonly number[], alreadyShown: boolean): boolean {
  if (alreadyShown || badges.length < SLOW_WINDOW) return false
  return quantile(badges.slice(-SLOW_WINDOW), 0.5) > SLOW_P50_MS
}

/** The suggestion's text, naming the fastest measured provider when there is one. */
export function fastLaneSuggestion(p50: number, warm: readonly WarmTtft[]): string {
  const fast = warm.find((w) => w.lane === 'fast')
  const best = [...warm]
    .filter((w) => w.lane !== 'fast' && (!fast || w.ttftMs < fast.ttftMs))
    .sort((a, b) => a.ttftMs - b.ttftMs)[0]
  const seconds = (p50 / 1000).toFixed(1)
  return best
    ? `Answers take ${seconds} s to appear. ${best.label} answers faster (${best.ttftMs} ms to first token): switch the fast lane in Settings › AI & Answers.`
    : `Answers take ${seconds} s to appear. A faster fast lane (Groq or Cerebras) helps: Settings › AI & Answers.`
}
