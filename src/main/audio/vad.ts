/**
 * Voice activity gate: decides which 40 ms frames are worth sending to speech-to-text.
 *
 * Energy threshold + hangover:
 *   - `attackChunks` loud chunks in a row open the gate (speech start); a single loud
 *     chunk (a key click, a bump) does not. A chunk is loud when it is above the threshold,
 *     which
 *     adapts: `marginDb` above the background noise floor (the 15th-percentile
 *     level of the last 10 s), clamped to [minThresholdDb, maxThresholdDb]. A fixed
 *     threshold doesn't work: system audio is digital silence between words, while a
 *     microphone with auto gain hovers around -45 dBFS with -30 dB peaks in a quiet room,
 *     while auto-gained speech lands around -25..-12 dBFS.
 *   - the gate stays open until `hangoverChunks` quiet chunks in a row (speech end), so
 *     short pauses between words don't cut a sentence apart
 *   - when the gate opens, the last `preRollChunks` quiet chunks are sent first, so the
 *     soft start of the first word isn't clipped
 * Everything else (silence) is dropped, which is what saves speech-to-text cost.
 */
import { chunksFor, type AudioChunk } from '@shared/audio'

export interface VadOptions {
  /** How far above the noise floor (dB) a chunk must be to count as speech. */
  marginDb: number
  /** Threshold limits (dBFS of chunk RMS). Also the threshold before any history exists. */
  minThresholdDb: number
  maxThresholdDb: number
  /** Chunks of history for the noise floor (250 = 10 s). */
  floorWindowChunks: number
  /** Percentile of recent levels taken as the noise floor (0..1). */
  floorPercentile: number
  /**
   * Chunks ignored right after capture starts: the stream fades in from silence (and a
   * mic's auto gain ramps up), which would skew the noise floor. Never sent.
   */
  settleChunks: number
  /** Chunks of noise-floor history needed (after settling) before the gate may open. */
  warmupChunks: number
  /** Loud chunks in a row needed to open the gate. */
  attackChunks: number
  /** Quiet chunks after speech before the gate closes. */
  hangoverChunks: number
  /** Quiet chunks before speech to include when the gate opens. */
  preRollChunks: number
}

export const DEFAULT_VAD: VadOptions = {
  marginDb: 20,
  minThresholdDb: -50,
  maxThresholdDb: -25,
  // Durations are set in ms and converted to 40 ms frames.
  floorWindowChunks: chunksFor(10_000),
  floorPercentile: 0.15,
  settleChunks: chunksFor(500),
  warmupChunks: chunksFor(1000),
  attackChunks: chunksFor(200),
  hangoverChunks: chunksFor(800),
  preRollChunks: chunksFor(300)
}

export type VadEvent = { type: 'speech-start'; at: number } | { type: 'speech-end'; at: number }

export interface VadStats {
  totalChunks: number
  speechChunks: number
}

export function rmsToDb(rms: number): number {
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity
}

export class VoiceActivityGate {
  private open = false
  private quietRun = 0
  private loudRun = 0
  private preRoll: AudioChunk[] = []
  private total = 0
  /** Chunks seen since the last reset (for settling). */
  private seen = 0
  private sent = 0
  /** Recent chunk levels (dBFS, clamped), oldest first. */
  private history: number[] = []
  private voiced = false

  constructor(private readonly options: VadOptions = DEFAULT_VAD) {}

  get speaking(): boolean {
    return this.open
  }

  /** Whether the last frame processed was above the speech threshold (voiced). */
  get lastVoiced(): boolean {
    return this.voiced
  }

  /** Current speech threshold in dBFS. */
  get thresholdDb(): number {
    const { minThresholdDb, maxThresholdDb, marginDb, floorPercentile } = this.options
    if (this.history.length === 0) return minThresholdDb
    const sorted = [...this.history].sort((a, b) => a - b)
    const floor = sorted[Math.floor((sorted.length - 1) * floorPercentile)]!
    return Math.min(maxThresholdDb, Math.max(minThresholdDb, floor + marginDb))
  }

  get stats(): VadStats {
    return { totalChunks: this.total, speechChunks: this.sent }
  }

  /**
   * Feeds one chunk. Returns the chunks to forward (possibly several when the gate opens
   * with pre-roll) and any speech start/end event.
   */
  process(
    chunk: AudioChunk,
    opts: { suppress?: boolean } = {}
  ): { forward: AudioChunk[]; event?: VadEvent } {
    this.total++
    this.seen++
    this.voiced = false
    if (this.seen <= this.options.settleChunks) return { forward: [] }
    if (opts.suppress) {
      // Not the user's voice (echo of the speakers): kept out of the noise floor and the
      // pre-roll, and never sent as audio. An open segment treats it as a pause: silence is
      // sent in its place (keeping speech-to-text timing intact) until the hangover ends it.
      this.loudRun = 0
      this.preRoll = []
      if (!this.open) return { forward: [] }
      const silent: AudioChunk = {
        ...chunk,
        pcm: new Int16Array(chunk.pcm.length),
        rms: 0,
        peak: 0
      }
      this.sent++
      this.quietRun++
      if (this.quietRun < this.options.hangoverChunks) return { forward: [silent] }
      this.open = false
      this.quietRun = 0
      return { forward: [silent], event: { type: 'speech-end', at: chunk.timestamp } }
    }
    const db = rmsToDb(chunk.rms)
    const warmedUp = this.history.length >= this.options.warmupChunks
    const loud = warmedUp && db >= this.thresholdDb
    this.voiced = loud
    this.history.push(Math.max(db, -100)) // digital silence counts as -100 dBFS
    if (this.history.length > this.options.floorWindowChunks) this.history.shift()

    if (!this.open) {
      // Buffer holds the pre-roll plus the loud chunks of a possible onset.
      this.preRoll.push(chunk)
      const capacity = this.options.preRollChunks + this.options.attackChunks
      if (this.preRoll.length > capacity) this.preRoll.shift()
      this.loudRun = loud ? this.loudRun + 1 : 0
      if (this.loudRun < this.options.attackChunks) return { forward: [] }
      this.open = true
      this.loudRun = 0
      this.quietRun = 0
      const forward = this.preRoll
      this.preRoll = []
      this.sent += forward.length
      return { forward, event: { type: 'speech-start', at: forward[0]!.timestamp } }
    }

    this.sent++
    if (loud) {
      this.quietRun = 0
      return { forward: [chunk] }
    }
    this.quietRun++
    if (this.quietRun >= this.options.hangoverChunks) {
      this.open = false
      this.quietRun = 0
      return { forward: [chunk], event: { type: 'speech-end', at: chunk.timestamp } }
    }
    return { forward: [chunk] }
  }

  /** Forget any open speech segment, pre-roll and noise history (capture stopped). */
  reset(): void {
    this.open = false
    this.quietRun = 0
    this.loudRun = 0
    this.seen = 0
    this.preRoll = []
    this.history = []
  }
}
