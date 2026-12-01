import { describe, expect, it } from 'vitest'
import { AUDIO_CHUNK_MS, AUDIO_CHUNK_SAMPLES, type AudioChunk } from '@shared/audio'
import { blockLevels, correlation, EchoGuard } from './echoGuard'
import { VoiceActivityGate, DEFAULT_VAD } from './vad'

const RATE = 16_000

/** Deterministic PRNG so the tests don't flake. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/**
 * Speech-like signal: noise shaped by syllables (80-300 ms bursts of varying loudness with
 * gaps), `seconds` long, as floats.
 */
function speech(seconds: number, seed: number, gain = 0.3): Float32Array {
  const r = rng(seed)
  const out = new Float32Array(seconds * RATE)
  let i = 0
  while (i < out.length) {
    const len = Math.floor((0.08 + r() * 0.22) * RATE)
    const amp = r() < 0.25 ? 0 : gain * (0.2 + r() * 0.8)
    for (let k = 0; k < len && i < out.length; k++, i++) out[i] = amp * (r() * 2 - 1)
  }
  return out
}

function noise(seconds: number, seed: number, gain: number): Float32Array {
  const r = rng(seed)
  return Float32Array.from({ length: seconds * RATE }, () => gain * (r() * 2 - 1))
}

/** a + b (b delayed by `delayMs`, scaled). */
function mix(a: Float32Array, b: Float32Array, scale = 1, delayMs = 0): Float32Array {
  const d = Math.round((delayMs / 1000) * RATE)
  return a.map((v, i) => v + (i >= d ? (b[i - d] ?? 0) * scale : 0))
}

function frames(signal: Float32Array, source: AudioChunk['source'], offsetMs = 0): AudioChunk[] {
  const out: AudioChunk[] = []
  for (let f = 0; (f + 1) * AUDIO_CHUNK_SAMPLES <= signal.length; f++) {
    const pcm = new Int16Array(AUDIO_CHUNK_SAMPLES)
    for (let i = 0; i < pcm.length; i++) {
      const v = Math.max(-1, Math.min(1, signal[f * AUDIO_CHUNK_SAMPLES + i]!))
      pcm[i] = Math.round(v * 32767)
    }
    out.push({
      source,
      seq: f,
      sampleRate: RATE,
      pcm,
      rms: 0,
      peak: 0,
      // A little arrival jitter, like real frames.
      timestamp: 1_000_000 + (f + 1) * AUDIO_CHUNK_MS + offsetMs + ((f * 7) % 9) - 4
    })
  }
  return out
}

/** Runs both streams in arrival order; returns the drop decision per mic frame. */
function run(
  system: Float32Array,
  mic: Float32Array,
  micOffsetMs = 0,
  guard = new EchoGuard()
): boolean[] {
  const sys = frames(system, 'system')
  const me = frames(mic, 'mic', micOffsetMs)
  const flags: boolean[] = []
  let s = 0
  for (const m of me) {
    while (s < sys.length && sys[s]!.timestamp <= m.timestamp) guard.pushSystem(sys[s++]!)
    flags.push(guard.checkMic(m))
  }
  return flags
}

const fraction = (flags: boolean[], from = 0) =>
  flags.slice(from).filter(Boolean).length / Math.max(1, flags.length - from)

describe('envelope helpers', () => {
  it('measures dBFS per block, flooring digital silence', () => {
    const pcm = new Int16Array(640)
    pcm.fill(16384, 0, 320)
    const [a, b] = blockLevels(pcm, 320)
    expect(a).toBeCloseTo(-6.02, 1)
    expect(b).toBe(-80)
  })

  it('correlates identical shapes at 1 and flat series at 0', () => {
    expect(correlation([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1)
    expect(correlation([1, 2, 3, 4], [5, 5, 5, 5])).toBe(0)
  })
})

describe('EchoGuard', () => {
  const SECONDS = 8
  const SETTLED = Math.round(4000 / AUDIO_CHUNK_MS) // judge after the first 4 s

  it('flags a mic that only hears the speakers (delayed, quieter, with room noise)', () => {
    const them = speech(SECONDS, 1)
    const mic = mix(noise(SECONDS, 2, 0.003), them, 0.25, 140)
    expect(fraction(run(them, mic), SETTLED)).toBeGreaterThan(0.9)
  })

  it('copes with the mic pipeline being stamped earlier than the speaker audio', () => {
    const them = speech(SECONDS, 3)
    const mic = mix(noise(SECONDS, 4, 0.003), them, 0.25, 60)
    expect(fraction(run(them, mic, -80), SETTLED)).toBeGreaterThan(0.9)
  })

  it('passes the user talking while the other side is quiet', () => {
    const them = noise(SECONDS, 5, 0.0005)
    const me = speech(SECONDS, 6)
    expect(fraction(run(them, me))).toBe(0)
  })

  it('passes independent speech on both sides (headphones)', () => {
    expect(fraction(run(speech(SECONDS, 7), speech(SECONDS, 8)))).toBe(0)
  })

  it('passes the user talking over the echo (double talk), drops the echo in their pauses', () => {
    const them = speech(SECONDS, 9)
    const user = speech(SECONDS, 10, 0.4)
    const mic = mix(user, them, 0.1, 140)
    const flags = run(them, mic)
    // Frames where the user is clearly speaking (well above the echo) must pass.
    const userDb = frames(user, 'mic').map((f) => blockLevels(f.pcm, f.pcm.length)[0]!)
    const speaking = flags.map((_, i) => i >= SETTLED && userDb[i]! > -25)
    const dropped = flags.filter((f, i) => f && speaking[i]).length
    expect(speaking.filter(Boolean).length).toBeGreaterThan(20)
    expect(dropped / speaking.filter(Boolean).length).toBeLessThan(0.1)
  })

  it('flags echo across seeds and delays, never independent talkers', () => {
    for (let seed = 20; seed < 30; seed++) {
      const them = speech(SECONDS, seed)
      const delay = 40 + (seed % 5) * 90 // 40..400 ms
      const echo = mix(noise(SECONDS, seed + 100, 0.003), them, 0.2, delay)
      expect(fraction(run(them, echo), SETTLED)).toBeGreaterThan(0.8)
      expect(fraction(run(them, speech(SECONDS, seed + 200)))).toBe(0)
    }
  })

  it('clears when the echo stops (headphones plugged in)', () => {
    const them = speech(SECONDS * 2, 11)
    const echo = mix(noise(SECONDS, 12, 0.003), them.subarray(0, SECONDS * RATE), 0.25, 140)
    const clean = speech(SECONDS, 13)
    const mic = new Float32Array(SECONDS * 2 * RATE)
    mic.set(echo)
    mic.set(clean, SECONDS * RATE)
    const flags = run(them, mic)
    const half = flags.length / 2
    expect(fraction(flags.slice(0, half), SETTLED)).toBeGreaterThan(0.9)
    expect(fraction(flags.slice(half + SETTLED))).toBe(0)
  })
})

describe('VoiceActivityGate suppress (echo)', () => {
  const chunk = (db: number, t: number): AudioChunk => ({
    source: 'mic',
    seq: t,
    sampleRate: RATE,
    pcm: new Int16Array(AUDIO_CHUNK_SAMPLES),
    rms: 10 ** (db / 20),
    peak: 0,
    timestamp: t * AUDIO_CHUNK_MS
  })
  const options = { ...DEFAULT_VAD, settleChunks: 0, warmupChunks: 0, attackChunks: 1 }

  it('sends silence instead of echo, ending an open segment after the hangover', () => {
    const vad = new VoiceActivityGate(options)
    for (let t = 0; t < 10; t++) vad.process(chunk(-60, t))
    expect(vad.process(chunk(-20, 10)).event?.type).toBe('speech-start')
    for (let i = 1; i < options.hangoverChunks; i++) {
      const out = vad.process(chunk(-20, 10 + i), { suppress: true })
      expect(out.event).toBeUndefined()
      expect(out.forward).toHaveLength(1)
      expect(out.forward[0]!.rms).toBe(0)
      expect(out.forward[0]!.pcm.every((v) => v === 0)).toBe(true)
    }
    const end = vad.process(chunk(-20, 10 + options.hangoverChunks), { suppress: true })
    expect(end.event?.type).toBe('speech-end')
    expect(vad.speaking).toBe(false)
    for (let t = 100; t < 130; t++) {
      expect(vad.process(chunk(-20, t), { suppress: true }).forward).toEqual([])
    }
  })

  it('keeps echo out of the noise floor and the pre-roll', () => {
    const vad = new VoiceActivityGate(options)
    for (let t = 0; t < 10; t++) vad.process(chunk(-60, t))
    const before = vad.thresholdDb
    for (let t = 10; t < 200; t++) vad.process(chunk(-15, t), { suppress: true })
    expect(vad.thresholdDb).toBe(before)
    const s = chunk(-20, 200)
    expect(vad.process(s).forward).toEqual([s]) // no echo frames as pre-roll
  })
})
