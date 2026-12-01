/**
 * Echo guard: notices when the mic ("Me") is just picking up the speakers ("Them"), i.e.
 * the user has no headphones and the browser's echo cancellation didn't remove the meeting
 * audio (it only knows about audio Chromium itself plays, not Zoom/Teams/Meet apps).
 *
 * Method: both streams are reduced to a loudness envelope (dB per 20 ms block). For each mic
 * frame, the last 3 s of the mic envelope is correlated (Pearson) against the system
 * envelope at each delay from -100 ms to +500 ms (speaker -> air -> mic, plus the two
 * capture pipelines' different latencies), and each delay's score is smoothed on its own.
 * A real echo builds up at one steady delay; chance matches between two people talking
 * wander between delays and don't. Echo mode switches on/off with hysteresis.
 *
 * Double talk: in echo mode, the echo's gain is estimated (mic minus speaker level at that
 * delay, low percentile so the user's own speech doesn't inflate it). A frame clearly louder
 * than the predicted echo is the user talking over the other side, and passes.
 */
import type { AudioChunk } from '@shared/audio'

export interface EchoGuardOptions {
  /** Envelope block length (ms). */
  blockMs: number
  /** Mic history compared per decision (ms). */
  windowMs: number
  /** Delay range searched (ms); negative = the mic frame is stamped earlier than the speaker's. */
  minLagMs: number
  maxLagMs: number
  /** A frame this much louder (dB) than the predicted echo is the user talking: it passes. */
  doubleTalkDb: number
  /** Smoothed correlation that turns the echo flag on / off again. */
  onThreshold: number
  offThreshold: number
  /** Smoothing per mic frame (0..1, weight of the newest score). */
  smoothing: number
  /** The other side must be talking: their envelope must vary at least this much (dB, std). */
  minSystemStdDb: number
  /** ...and be at least this loud on average (dBFS). */
  minSystemDb: number
  /** The mic must carry something besides steady noise (dB, std). */
  minMicStdDb: number
}

export const DEFAULT_ECHO_GUARD: EchoGuardOptions = {
  blockMs: 20,
  windowMs: 3000,
  minLagMs: -100,
  maxLagMs: 500,
  doubleTalkDb: 8,
  onThreshold: 0.75,
  offThreshold: 0.5,
  smoothing: 0.1,
  minSystemStdDb: 6,
  minSystemDb: -55,
  minMicStdDb: 3
}

const FLOOR_DB = -80

interface Envelope {
  /** Block end times (ms) and levels (dBFS, floored), oldest first. */
  times: number[]
  levels: number[]
}

/** dBFS per block of `blockSamples`, for one frame. */
export function blockLevels(pcm: Int16Array, blockSamples: number): number[] {
  const out: number[] = []
  for (let start = 0; start + blockSamples <= pcm.length; start += blockSamples) {
    let sum = 0
    for (let i = start; i < start + blockSamples; i++) {
      const v = pcm[i]! / 32768
      sum += v * v
    }
    const rms = Math.sqrt(sum / blockSamples)
    out.push(rms > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(rms)) : FLOOR_DB)
  }
  return out
}

function stats(values: number[]): { mean: number; std: number } {
  let sum = 0
  for (const v of values) sum += v
  const mean = sum / values.length
  let sq = 0
  for (const v of values) sq += (v - mean) * (v - mean)
  return { mean, std: Math.sqrt(sq / values.length) }
}

/** Pearson correlation of two equal-length series (0 when either is flat). */
export function correlation(a: number[], b: number[]): number {
  const sa = stats(a)
  const sb = stats(b)
  if (sa.std < 1e-6 || sb.std < 1e-6) return 0
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i]! - sa.mean) * (b[i]! - sb.mean)
  return sum / (a.length * sa.std * sb.std)
}

export class EchoGuard {
  private readonly system: Envelope = { times: [], levels: [] }
  private readonly mic: Envelope = { times: [], levels: [] }
  /** Smoothed correlation per delay (index = (lag - minLag) / blockMs). */
  private scores: number[] = []
  private bestLag = 0
  /** The last mic frame passed as double talk (tests). */
  lastDoubleTalk = false
  private echo = false

  constructor(
    private readonly options: EchoGuardOptions = DEFAULT_ECHO_GUARD,
    private readonly sampleRate = 16_000
  ) {}

  /** The mic is currently mirroring the speakers. */
  get echoing(): boolean {
    return this.echo
  }

  /** Best smoothed correlation (for logs and tests). */
  get smoothedScore(): number {
    return this.scores.length ? Math.max(...this.scores) : 0
  }

  private get blockSamples(): number {
    return Math.round((this.options.blockMs * this.sampleRate) / 1000)
  }

  private get windowBlocks(): number {
    return Math.round(this.options.windowMs / this.options.blockMs)
  }

  private append(env: Envelope, chunk: AudioChunk, keepMs: number): void {
    const levels = blockLevels(chunk.pcm, this.blockSamples)
    const frameMs = (chunk.pcm.length / this.sampleRate) * 1000
    // chunk.timestamp is when the frame ended; spread its blocks back from there.
    const start = chunk.timestamp - frameMs
    levels.forEach((level, i) => {
      env.times.push(start + (i + 1) * this.options.blockMs)
      env.levels.push(level)
    })
    const oldest = chunk.timestamp - keepMs
    let drop = 0
    while (drop < env.times.length && env.times[drop]! < oldest) drop++
    if (drop) {
      env.times.splice(0, drop)
      env.levels.splice(0, drop)
    }
  }

  /** Feed every system ("Them") frame. */
  pushSystem(chunk: AudioChunk): void {
    const { windowMs, maxLagMs, blockMs } = this.options
    this.append(this.system, chunk, windowMs + maxLagMs + 4 * blockMs)
  }

  /** System level at time `t` (nearest block), or null when there is none close by. */
  private systemAt(t: number): number | null {
    const { times, levels } = this.system
    let lo = 0
    let hi = times.length - 1
    if (hi < 0) return null
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (times[mid]! < t) lo = mid + 1
      else hi = mid
    }
    let best = lo
    if (lo > 0 && Math.abs(times[lo - 1]! - t) < Math.abs(times[lo]! - t)) best = lo - 1
    return Math.abs(times[best]! - t) <= this.options.blockMs ? levels[best]! : null
  }

  /**
   * System levels at the mic window's times minus `lag` (null where there is none). The newest
   * blocks can be missing: with the mic stamped ahead of the speakers, the matching system
   * frame hasn't arrived yet.
   */
  private systemWindow(micTimes: number[], lag: number): (number | null)[] {
    return micTimes.map((t) => this.systemAt(t - lag))
  }

  /** Correlation of the mic window with the system envelope at each delay (NaN = no evidence). */
  private correlations(micLevels: number[], micTimes: number[]): number[] {
    const { minLagMs, maxLagMs, blockMs, minSystemStdDb, minSystemDb, minMicStdDb } = this.options
    const out: number[] = []
    const micActive = stats(micLevels).std >= minMicStdDb
    const needed = Math.ceil(micLevels.length * 0.9)
    for (let lag = minLagMs; lag <= maxLagMs; lag += blockMs) {
      if (!micActive) {
        out.push(NaN)
        continue
      }
      const window = this.systemWindow(micTimes, lag)
      const mic: number[] = []
      const sys: number[] = []
      window.forEach((v, i) => {
        if (v === null) return
        mic.push(micLevels[i]!)
        sys.push(v)
      })
      if (sys.length < needed) {
        out.push(NaN)
        continue
      }
      const s = stats(sys)
      // The other side is quiet (or the mic is just steady noise): nothing to judge by, so
      // the scores hold rather than decay.
      out.push(s.std < minSystemStdDb || s.mean < minSystemDb ? NaN : correlation(mic, sys))
    }
    return out
  }

  /** The user is talking over the echo: this frame is clearly louder than the echo predicts. */
  private doubleTalk(micLevels: number[], micTimes: number[], frameBlocks: number): boolean {
    const sys = this.systemWindow(micTimes, this.bestLag)
    const diffs: number[] = []
    sys.forEach((v, i) => {
      if (v !== null && v > this.options.minSystemDb) diffs.push(micLevels[i]! - v)
    })
    if (diffs.length === 0) return true // can't estimate the echo: let it through
    diffs.sort((a, b) => a - b)
    const gain = diffs[Math.floor((diffs.length - 1) * 0.25)]!
    // The mic's own noise floor: in the other side's pauses the predicted echo is near
    // silence, and plain room noise must not count as the user talking.
    const floor = [...micLevels].sort((x, y) => x - y)[Math.floor(micLevels.length * 0.1)]!
    // The newest system levels, for mic blocks whose speaker audio hasn't arrived yet.
    const latest = Math.max(...this.system.levels.slice(-3))
    // Compare against the loudest neighbouring block: the block grid and frame timestamps
    // don't line up exactly, so syllable edges would otherwise look like double talk.
    for (let i = sys.length - frameBlocks; i < sys.length; i++) {
      const near = [sys[i - 1], sys[i], sys[i + 1]].filter((v): v is number => v != null)
      const expected = near.length ? Math.max(...near) : latest
      const level = micLevels[i]!
      const { doubleTalkDb } = this.options
      if (level > expected + gain + doubleTalkDb && level > floor + doubleTalkDb) return true
    }
    return false
  }

  /** Feed a mic ("Me") frame; returns true if it is echo of the speakers and should be dropped. */
  checkMic(chunk: AudioChunk): boolean {
    const { windowMs, blockMs, minLagMs, smoothing, onThreshold, offThreshold } = this.options
    this.append(this.mic, chunk, windowMs + 4 * blockMs)
    const n = this.windowBlocks
    if (this.mic.levels.length < n) return false
    const micLevels = this.mic.levels.slice(-n)
    const micTimes = this.mic.times.slice(-n)

    const r = this.correlations(micLevels, micTimes)
    if (this.scores.length !== r.length) this.scores = r.map(() => 0)
    this.lastDoubleTalk = false
    let best = 0
    for (let i = 0; i < r.length; i++) {
      if (!Number.isNaN(r[i]!)) this.scores[i]! += smoothing * (r[i]! - this.scores[i]!)
      if (this.scores[i]! > this.scores[best]!) best = i
    }
    const score = this.scores[best]!
    this.bestLag = minLagMs + best * blockMs
    if (!this.echo && score >= onThreshold) this.echo = true
    else if (this.echo && score <= offThreshold) this.echo = false
    if (!this.echo) return false

    const frameBlocks = Math.max(1, Math.round(chunk.pcm.length / this.blockSamples))
    this.lastDoubleTalk = this.doubleTalk(micLevels, micTimes, frameBlocks)
    return !this.lastDoubleTalk
  }

  /** Forget everything (a stream stopped or restarted). */
  reset(): void {
    this.system.times = []
    this.system.levels = []
    this.mic.times = []
    this.mic.levels = []
    this.scores = []
    this.bestLag = 0
    this.echo = false
  }
}
