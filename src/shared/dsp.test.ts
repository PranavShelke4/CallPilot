import { describe, expect, it } from 'vitest'
import {
  Chunker,
  downmixInto,
  floatToPcm16,
  LevelMeter,
  Resampler,
  type LevelReading,
  type PcmChunk
} from './dsp'

/** Runs a signal through the resampler in 128-frame quanta, like an AudioWorklet. */
function resample(signal: Float32Array, inRate: number, outRate: number): Float32Array {
  const r = new Resampler(inRate, outRate)
  const out: number[] = []
  for (let i = 0; i < signal.length; i += 128) {
    const block = signal.subarray(i, Math.min(i + 128, signal.length))
    r.process(block, block.length, (s) => out.push(s))
  }
  return Float32Array.from(out)
}

function sine(freq: number, rate: number, seconds: number, amp = 0.8): Float32Array {
  const n = Math.round(rate * seconds)
  return Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate))
}

/** Amplitude of `freq` in `x` (single-bin DFT), skipping the filter warm-up. */
function amplitudeAt(x: Float32Array, freq: number, rate: number, skip = 200): number {
  let re = 0
  let im = 0
  const n = x.length - skip
  for (let i = skip; i < x.length; i++) {
    re += x[i]! * Math.cos((2 * Math.PI * freq * i) / rate)
    im -= x[i]! * Math.sin((2 * Math.PI * freq * i) / rate)
  }
  return (2 * Math.hypot(re, im)) / n
}

describe('downmixInto', () => {
  it('averages channels', () => {
    const out = new Float32Array(3)
    downmixInto([Float32Array.of(1, 0, -1), Float32Array.of(0, 0, 1)], out, 3)
    expect(Array.from(out)).toEqual([0.5, 0, 0])
  })

  it('copies mono and silences missing input', () => {
    const out = new Float32Array(2)
    downmixInto([Float32Array.of(0.25, -0.5)], out, 2)
    expect(Array.from(out)).toEqual([0.25, -0.5])
    downmixInto([], out, 2)
    expect(Array.from(out)).toEqual([0, 0])
  })
})

describe('floatToPcm16', () => {
  it.each([
    [0, 0],
    [1, 32767],
    [-1, -32768],
    [0.5, 16384],
    [2, 32767],
    [-3, -32768]
  ])('%f -> %i', (input, expected) => {
    expect(floatToPcm16(input)).toBe(expected)
  })
})

describe('Resampler', () => {
  it.each([48_000, 44_100, 96_000, 8_000])(
    'produces the right number of samples from %i Hz',
    (rate) => {
      const out = resample(sine(440, rate, 1), rate, 16_000)
      // One second in -> one second out, minus the filter delay (halfWidth input samples).
      const delayOut = Math.ceil((new Resampler(rate, 16_000).halfWidth * 16_000) / rate)
      expect(out.length).toBeGreaterThanOrEqual(16_000 - delayOut - 1)
      expect(out.length).toBeLessThanOrEqual(16_000)
    }
  )

  it.each([48_000, 44_100])(
    'keeps a 1 kHz tone at the same frequency and level (%i Hz in)',
    (rate) => {
      const out = resample(sine(1000, rate, 1, 0.8), rate, 16_000)
      expect(amplitudeAt(out, 1000, 16_000)).toBeCloseTo(0.8, 1)
    }
  )

  it('passes speech-band tones (up to 6 kHz) with little loss', () => {
    const out = resample(sine(6000, 48_000, 1, 0.5), 48_000, 16_000)
    expect(amplitudeAt(out, 6000, 16_000)).toBeGreaterThan(0.45)
  })

  it('attenuates 9 kHz (would alias to 7 kHz) by more than 40 dB', () => {
    const out = resample(sine(9000, 48_000, 1, 0.8), 48_000, 16_000)
    expect(amplitudeAt(out, 7000, 16_000)).toBeLessThan(0.008)
  })

  it('removes content above 8 kHz instead of aliasing it', () => {
    // 12 kHz at 48 kHz would alias to 4 kHz after naive decimation to 16 kHz.
    const out = resample(sine(12_000, 48_000, 1, 0.8), 48_000, 16_000)
    expect(amplitudeAt(out, 4000, 16_000)).toBeLessThan(0.01)
    const rms = Math.sqrt(out.slice(200).reduce((s, x) => s + x * x, 0) / (out.length - 200))
    expect(rms).toBeLessThan(0.01)
  })

  it('gives the same result whatever the block size', () => {
    const signal = sine(700, 48_000, 0.2)
    const a = resample(signal, 48_000, 16_000)
    const r = new Resampler(48_000, 16_000)
    const b: number[] = []
    let i = 0
    for (const size of [1, 37, 128, 500, 3]) {
      while (i < signal.length) {
        const block = signal.subarray(i, Math.min(i + size, signal.length))
        r.process(block, block.length, (s) => b.push(s))
        i += size
        if (size !== 3) break
      }
    }
    expect(b.length).toBe(a.length)
    b.forEach((v, k) => expect(v).toBeCloseTo(a[k]!, 5))
  })
})

describe('Chunker', () => {
  it('emits 1600-sample chunks with RMS and peak', () => {
    const chunks: PcmChunk[] = []
    const c = new Chunker(1600, (chunk) => chunks.push(chunk))
    const tone = sine(1000, 16_000, 0.35, 0.5) // 5600 samples -> 3 full chunks
    tone.forEach((s) => c.push(s))

    expect(chunks).toHaveLength(3)
    for (const chunk of chunks) {
      expect(chunk.pcm).toBeInstanceOf(Int16Array)
      expect(chunk.pcm.length).toBe(1600)
      expect(chunk.rms).toBeCloseTo(0.5 / Math.SQRT2, 2)
      expect(chunk.peak).toBeCloseTo(0.5, 2)
    }
    expect(chunks[0]!.pcm).not.toBe(chunks[1]!.pcm) // fresh buffer each time
  })

  it('reports silence as zero level', () => {
    const chunks: PcmChunk[] = []
    const c = new Chunker(160, (chunk) => chunks.push(chunk))
    for (let i = 0; i < 160; i++) c.push(0)
    expect(chunks[0]).toMatchObject({ rms: 0, peak: 0 })
  })
})

describe('LevelMeter', () => {
  it('reports RMS and peak every `size` samples, independent of the frame size', () => {
    const levels: LevelReading[] = []
    const meter = new LevelMeter(800, (l) => levels.push(l)) // 50 ms at 16 kHz
    for (let i = 0; i < 800; i++) meter.push(i % 2 ? 0.5 : -0.5)
    for (let i = 0; i < 800; i++) meter.push(i === 10 ? -2 : 0) // clamped to full scale
    for (let i = 0; i < 799; i++) meter.push(1) // not complete yet
    expect(levels).toHaveLength(2)
    expect(levels[0]!.rms).toBeCloseTo(0.5)
    expect(levels[0]!.peak).toBeCloseTo(0.5)
    expect(levels[1]!.peak).toBe(1)
    expect(levels[1]!.rms).toBeCloseTo(Math.sqrt(1 / 800))
  })
})
