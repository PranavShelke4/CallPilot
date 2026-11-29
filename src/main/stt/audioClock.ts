/**
 * Maps a provider's stream time (seconds of audio sent on one connection) back to
 * wall-clock time.
 *
 * The provider only receives what the voice gate passes, with silences cut out, and its
 * clock restarts at 0 on every connection. Recording when each sent chunk was captured
 * lets a result at "stream second 12.3" be placed at the real moment it was said.
 *
 * Positions are kept in whole samples: summing float seconds (0.1 + 0.1 + 0.1) drifts
 * and would put results at a run boundary into the wrong run.
 */
export class AudioClock {
  /** Stream offset (samples) at which each recorded run starts, ascending. */
  private offsets: number[] = []
  /** Wall-clock start (ms) of each run. */
  private walls: number[] = []
  private sentSamples = 0

  constructor(private readonly sampleRate: number) {}

  /** Seconds of audio sent so far on this connection. */
  get position(): number {
    return this.sentSamples / this.sampleRate
  }

  /** Records that `samples` captured starting at `capturedAt` (ms) were just sent. */
  record(capturedAt: number, samples: number): void {
    const last = this.walls.length - 1
    const expectedWall =
      last >= 0
        ? this.walls[last]! + ((this.sentSamples - this.offsets[last]!) / this.sampleRate) * 1000
        : NaN
    // Contiguous with the previous run (within 5 ms)? Then extend it.
    if (!(Math.abs(expectedWall - capturedAt) < 5)) {
      this.offsets.push(this.sentSamples)
      this.walls.push(capturedAt)
    }
    this.sentSamples += samples
  }

  /** Wall-clock ms for a stream time in seconds. */
  toWall(streamSeconds: number): number {
    if (this.offsets.length === 0) return Date.now()
    const sample = Math.round(streamSeconds * this.sampleRate)
    // Last run starting at or before this sample.
    let lo = 0
    let hi = this.offsets.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.offsets[mid]! <= sample) lo = mid
      else hi = mid - 1
    }
    return Math.round(this.walls[lo]! + ((sample - this.offsets[lo]!) / this.sampleRate) * 1000)
  }

  /** New connection: stream time starts again at 0. */
  reset(): void {
    this.offsets = []
    this.walls = []
    this.sentSamples = 0
  }
}
