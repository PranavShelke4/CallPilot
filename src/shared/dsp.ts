/**
 * Real-time audio DSP used inside the AudioWorklet: downmix to mono, resample with an
 * anti-aliasing filter, convert to PCM16, and cut into fixed-size chunks with levels.
 *
 * Everything is streaming (state carries across 128-frame render quanta) and avoids
 * per-block allocations, since it runs on the audio rendering thread.
 */

/** Averages all channels of one render quantum into `out` (mono). */
export function downmixInto(
  channels: readonly Float32Array[],
  out: Float32Array,
  frames: number
): void {
  const count = channels.length
  if (count === 0) {
    out.fill(0, 0, frames)
    return
  }
  if (count === 1) {
    out.set(channels[0]!.subarray(0, frames))
    return
  }
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < count; c++) sum += channels[c]![i]!
    out[i] = sum / count
  }
}

/** Float sample (-1..1) to signed 16-bit, clamped. */
export function floatToPcm16(sample: number): number {
  const s = sample > 1 ? 1 : sample < -1 ? -1 : sample
  return s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
}

/**
 * Streaming windowed-sinc resampler (any ratio). A Blackman-windowed low-pass filter at
 * 89% of the lower Nyquist frequency (about 7.1 kHz for 16 kHz output) removes content
 * that would alias, then output samples are interpolated at fractional input positions.
 * The kernel is precomputed for PHASES sub-sample offsets.
 *
 * The kernel is 48 output samples wide (144 taps at 48 kHz in), giving a transition band
 * of about 1.8 kHz: speech up to ~6 kHz passes, content above ~8 kHz is removed.
 * Latency: halfWidth input samples (1.5 ms).
 */
export class Resampler {
  static readonly PHASES = 256
  /** Kernel half-width in output samples. */
  static readonly HALF_WIDTH_OUT = 24

  readonly halfWidth: number
  private readonly step: number
  private readonly kernel: Float32Array
  private readonly taps: number
  private buffer: Float32Array
  private length: number
  /** Position of the next output sample, in input samples relative to buffer[0]. */
  private position: number

  constructor(
    readonly inputRate: number,
    readonly outputRate: number
  ) {
    if (inputRate <= 0 || outputRate <= 0) throw new Error('Sample rates must be positive')
    this.step = inputRate / outputRate
    this.halfWidth = Math.ceil(Resampler.HALF_WIDTH_OUT * Math.max(1, this.step))
    this.taps = this.halfWidth * 2
    const cutoff = (0.89 * Math.min(inputRate, outputRate)) / 2 / inputRate // cycles per input sample
    this.kernel = Resampler.buildKernel(cutoff, this.halfWidth)
    this.buffer = new Float32Array(4096 + this.taps)
    // Prefill with silence so the first output is centred on input sample 0.
    this.length = this.halfWidth
    this.position = this.halfWidth - 1
  }

  private static buildKernel(cutoff: number, HALF_WIDTH: number): Float32Array {
    const { PHASES } = Resampler
    const taps = HALF_WIDTH * 2
    const kernel = new Float32Array((PHASES + 1) * taps)
    for (let p = 0; p <= PHASES; p++) {
      const frac = p / PHASES
      let sum = 0
      for (let k = 0; k < taps; k++) {
        // Distance from tap k to the output position (input index floor + frac).
        const x = k - (HALF_WIDTH - 1) - frac
        const sinc = x === 0 ? 1 : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x)
        const w =
          0.42 +
          0.5 * Math.cos((Math.PI * x) / HALF_WIDTH) +
          0.08 * Math.cos((2 * Math.PI * x) / HALF_WIDTH)
        const value = Math.abs(x) >= HALF_WIDTH ? 0 : (x === 0 ? 2 * cutoff : sinc) * w
        kernel[p * taps + k] = value
        sum += value
      }
      // Normalise each phase to unity DC gain.
      for (let k = 0; k < taps; k++) kernel[p * taps + k]! /= sum || 1
    }
    return kernel
  }

  /** Feeds `frames` input samples; calls `emit` for every output sample now available. */
  process(input: Float32Array, frames: number, emit: (sample: number) => void): void {
    this.ensureCapacity(this.length + frames)
    this.buffer.set(input.subarray(0, frames), this.length)
    this.length += frames

    const { PHASES } = Resampler
    const HALF_WIDTH = this.halfWidth
    const taps = this.taps
    const buffer = this.buffer
    const kernel = this.kernel
    while (true) {
      const base = Math.floor(this.position)
      if (base + HALF_WIDTH >= this.length) break
      const phase = Math.round((this.position - base) * PHASES)
      const start = base - (HALF_WIDTH - 1)
      const k0 = phase * taps
      let acc = 0
      for (let k = 0; k < taps; k++) acc += buffer[start + k]! * kernel[k0 + k]!
      emit(acc)
      this.position += this.step
    }

    // Drop input that no future output needs.
    const keepFrom = Math.max(0, Math.floor(this.position) - (this.halfWidth - 1))
    if (keepFrom > 0) {
      buffer.copyWithin(0, keepFrom, this.length)
      this.length -= keepFrom
      this.position -= keepFrom
    }
  }

  private ensureCapacity(size: number): void {
    if (size <= this.buffer.length) return
    const next = new Float32Array(Math.max(size, this.buffer.length * 2))
    next.set(this.buffer.subarray(0, this.length))
    this.buffer = next
  }
}

export interface PcmChunk {
  pcm: Int16Array
  rms: number
  peak: number
}

export interface LevelReading {
  rms: number
  peak: number
}

/** What the PCM16 worklet posts to its page: audio frames, and levels on their own clock. */
export type WorkletMessage = ({ type: 'frame' } & PcmChunk) | ({ type: 'level' } & LevelReading)

/** RMS and peak over every `size` samples (the meters' clock, independent of frame size). */
export class LevelMeter {
  private count = 0
  private sumSquares = 0
  private peak = 0

  constructor(
    private readonly size: number,
    private readonly onLevel: (level: LevelReading) => void
  ) {}

  push(sample: number): void {
    const a = sample < 0 ? (sample < -1 ? 1 : -sample) : sample > 1 ? 1 : sample
    this.sumSquares += a * a
    if (a > this.peak) this.peak = a
    if (++this.count === this.size) {
      const level = { rms: Math.sqrt(this.sumSquares / this.size), peak: this.peak }
      this.count = 0
      this.sumSquares = 0
      this.peak = 0
      this.onLevel(level)
    }
  }
}

/** Collects float samples into fixed-size PCM16 chunks, tracking RMS and peak. */
export class Chunker {
  private pcm: Int16Array
  private count = 0
  private sumSquares = 0
  private peak = 0

  constructor(
    private readonly size: number,
    private readonly onChunk: (chunk: PcmChunk) => void
  ) {
    this.pcm = new Int16Array(size)
  }

  push(sample: number): void {
    const s = sample > 1 ? 1 : sample < -1 ? -1 : sample
    this.pcm[this.count++] = floatToPcm16(s)
    this.sumSquares += s * s
    const a = s < 0 ? -s : s
    if (a > this.peak) this.peak = a
    if (this.count === this.size) {
      const chunk: PcmChunk = {
        pcm: this.pcm,
        rms: Math.sqrt(this.sumSquares / this.size),
        peak: this.peak
      }
      // A fresh buffer per chunk: the filled one is transferred to the main thread.
      this.pcm = new Int16Array(this.size)
      this.count = 0
      this.sumSquares = 0
      this.peak = 0
      this.onChunk(chunk)
    }
  }
}
