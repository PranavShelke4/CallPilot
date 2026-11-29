import { describe, expect, it } from 'vitest'
import type { AudioChunk } from '@shared/audio'
import { PcmRingBuffer } from './ring'
import { DEFAULT_VAD, rmsToDb, VoiceActivityGate } from './vad'

let t = 0
function chunk(db: number): AudioChunk {
  t += 100
  return {
    source: 'mic',
    seq: t / 100,
    sampleRate: 16_000,
    pcm: new Int16Array(1600),
    rms: db === -Infinity ? 0 : 10 ** (db / 20),
    peak: 0,
    timestamp: t
  }
}

const QUIET = -60
const SPEECH = -25

describe('rmsToDb', () => {
  it('converts linear RMS to dBFS', () => {
    expect(rmsToDb(1)).toBe(0)
    expect(rmsToDb(0.1)).toBeCloseTo(-20)
    expect(rmsToDb(0)).toBe(-Infinity)
  })
})

describe('VoiceActivityGate', () => {
  // attackChunks: 1 here to test pre-roll/hangover in isolation; the attack has its own tests.
  const options = {
    ...DEFAULT_VAD,
    settleChunks: 0,
    warmupChunks: 0,
    attackChunks: 1,
    hangoverChunks: 3,
    preRollChunks: 2
  }

  it('drops silence', () => {
    const vad = new VoiceActivityGate(options)
    for (let i = 0; i < 20; i++) expect(vad.process(chunk(QUIET)).forward).toEqual([])
    expect(vad.process(chunk(-Infinity)).forward).toEqual([]) // digital silence
    expect(vad.stats).toEqual({ totalChunks: 21, speechChunks: 0 })
  })

  it('opens on speech with pre-roll and reports speech-start at the first pre-roll chunk', () => {
    const vad = new VoiceActivityGate(options)
    const q1 = chunk(QUIET)
    const q2 = chunk(QUIET)
    const q3 = chunk(QUIET)
    ;[q1, q2, q3].forEach((c) => vad.process(c))
    const s = chunk(SPEECH)
    const out = vad.process(s)

    expect(out.forward).toEqual([q2, q3, s]) // only the last 2 quiet chunks
    expect(out.event).toEqual({ type: 'speech-start', at: q2.timestamp })
    expect(vad.speaking).toBe(true)
  })

  it('keeps short pauses inside a segment and closes after the hangover', () => {
    const vad = new VoiceActivityGate(options)
    vad.process(chunk(SPEECH))
    // A 2-chunk pause (shorter than the 3-chunk hangover) stays inside the segment.
    expect(vad.process(chunk(QUIET)).forward).toHaveLength(1)
    expect(vad.process(chunk(QUIET)).forward).toHaveLength(1)
    expect(vad.process(chunk(SPEECH)).event).toBeUndefined()

    vad.process(chunk(QUIET))
    vad.process(chunk(QUIET))
    const last = chunk(QUIET)
    const out = vad.process(last)
    expect(out.forward).toEqual([last]) // the hangover tail is sent
    expect(out.event).toEqual({ type: 'speech-end', at: last.timestamp })
    expect(vad.speaking).toBe(false)
    expect(vad.process(chunk(QUIET)).forward).toEqual([])
  })

  it('counts what was sent, for cost stats', () => {
    const vad = new VoiceActivityGate(options)
    for (let i = 0; i < 10; i++) vad.process(chunk(QUIET))
    for (let i = 0; i < 5; i++) vad.process(chunk(SPEECH))
    for (let i = 0; i < 10; i++) vad.process(chunk(QUIET))
    // 2 pre-roll + 5 speech + 3 hangover
    expect(vad.stats).toEqual({ totalChunks: 25, speechChunks: 10 })
  })

  it('reset drops an open segment and the pre-roll', () => {
    const vad = new VoiceActivityGate(options)
    vad.process(chunk(QUIET))
    vad.process(chunk(SPEECH))
    vad.reset()
    expect(vad.speaking).toBe(false)
    expect(vad.process(chunk(SPEECH)).forward).toHaveLength(1) // no stale pre-roll
  })
})

describe('PcmRingBuffer', () => {
  it('keeps everything until full', () => {
    const r = new PcmRingBuffer(10)
    r.push(Int16Array.of(1, 2, 3))
    r.push(Int16Array.of(4, 5))
    expect(Array.from(r.snapshot())).toEqual([1, 2, 3, 4, 5])
  })

  it('keeps only the newest samples once it wraps', () => {
    const r = new PcmRingBuffer(5)
    r.push(Int16Array.of(1, 2, 3))
    r.push(Int16Array.of(4, 5, 6, 7))
    expect(r.length).toBe(5)
    expect(Array.from(r.snapshot())).toEqual([3, 4, 5, 6, 7])
    r.push(Int16Array.of(8))
    expect(Array.from(r.snapshot())).toEqual([4, 5, 6, 7, 8])
  })

  it('handles a push larger than the capacity', () => {
    const r = new PcmRingBuffer(4)
    r.push(Int16Array.of(9))
    r.push(Int16Array.of(1, 2, 3, 4, 5, 6))
    expect(Array.from(r.snapshot())).toEqual([3, 4, 5, 6])
  })

  it('holds 30 s of 16 kHz audio in 100 ms chunks', () => {
    const r = new PcmRingBuffer(30 * 16_000)
    for (let i = 0; i < 400; i++) r.push(new Int16Array(1600).fill(i)) // 40 s
    const s = r.snapshot()
    expect(s.length).toBe(480_000)
    expect(s[0]).toBe(100) // the first 10 s are gone
    expect(s.at(-1)).toBe(399)
  })

  it('clears', () => {
    const r = new PcmRingBuffer(4)
    r.push(Int16Array.of(1, 2))
    r.clear()
    expect(r.snapshot().length).toBe(0)
  })
})

describe('VoiceActivityGate adaptive threshold', () => {
  const speechRun = (vad: VoiceActivityGate, db: number, n: number) => {
    let sent = 0
    for (let i = 0; i < n; i++) sent += vad.process(chunk(db)).forward.length
    return sent
  }

  it('ignores steady background noise from an auto-gained mic (-36 dBFS)', () => {
    const vad = new VoiceActivityGate()
    speechRun(vad, -36, 20) // the floor adapts (an early false start closes after the hangover)
    expect(speechRun(vad, -36, 100)).toBe(0)
    expect(vad.thresholdDb).toBe(DEFAULT_VAD.maxThresholdDb) // -36 + 20, capped at -25
  })

  it('still detects speech over that noise', () => {
    const vad = new VoiceActivityGate()
    speechRun(vad, -36, 50)
    expect(vad.process(chunk(-18)).event).toBeUndefined() // attack: needs 2 loud chunks
    expect(vad.process(chunk(-18)).event?.type).toBe('speech-start')
  })

  it('treats system-audio digital silence as silence and opens on quiet speech', () => {
    const vad = new VoiceActivityGate()
    expect(speechRun(vad, -Infinity, 30)).toBe(0)
    expect(vad.thresholdDb).toBe(DEFAULT_VAD.minThresholdDb)
    vad.process(chunk(-40))
    expect(vad.process(chunk(-40)).event?.type).toBe('speech-start')
  })

  it('keeps the floor at the noise during continuous conversation', () => {
    const vad = new VoiceActivityGate()
    // 10 s of talk: 70% speech at -20 dBFS, pauses at -50 dBFS.
    for (let i = 0; i < 100; i++) vad.process(chunk(i % 10 < 7 ? -20 : -50))
    expect(vad.thresholdDb).toBeCloseTo(-30, 0) // pauses at -50 + 20 dB margin
  })

  it('caps the threshold so very loud noise does not hide speech entirely', () => {
    const vad = new VoiceActivityGate()
    speechRun(vad, -15, 100)
    expect(vad.thresholdDb).toBe(DEFAULT_VAD.maxThresholdDb)
  })
})

describe('VoiceActivityGate attack', () => {
  it('ignores single loud chunks (key clicks, bumps)', () => {
    const vad = new VoiceActivityGate()
    for (let i = 0; i < 30; i++) vad.process(chunk(-55))
    for (let i = 0; i < 10; i++) {
      expect(vad.process(chunk(-20)).forward).toEqual([]) // click
      expect(vad.process(chunk(-55)).forward).toEqual([])
    }
    expect(vad.stats.speechChunks).toBe(0)
  })

  it('opens on two loud chunks and sends the pre-roll plus both', () => {
    const vad = new VoiceActivityGate()
    const quiet = Array.from({ length: 30 }, () => chunk(-55))
    quiet.forEach((c) => vad.process(c))
    const s1 = chunk(-20)
    const s2 = chunk(-20)
    expect(vad.process(s1).forward).toEqual([])
    const out = vad.process(s2)
    expect(out.forward).toEqual([...quiet.slice(-3), s1, s2])
    expect(out.event).toEqual({ type: 'speech-start', at: quiet.at(-3)!.timestamp })
  })

  it('rejects a fluctuating quiet room like the one measured live (-59..-30 dBFS)', () => {
    // Levels recorded from a real auto-gained laptop mic with nothing playing.
    const room = [
      -46, -37, -35, -38, -44, -46, -46, -42, -45, -49, -51, -47, -39, -42, -38, -38, -42, -37, -47,
      -53, -57, -54, -55, -41, -38, -38, -43, -37, -42, -52, -36, -41, -35, -45, -43, -39, -44, -38,
      -42, -43, -47, -51, -49, -43, -48, -42, -35, -30, -37, -43, -36, -38, -50, -51, -52, -48, -51,
      -55, -51, -53, -51, -39, -45, -50, -49, -51, -52, -58, -59, -54, -53, -50, -46, -44, -48, -49,
      -51, -52, -40, -46
    ]
    const vad = new VoiceActivityGate()
    room.forEach((db) => vad.process(chunk(db)))
    room.forEach((db) => vad.process(chunk(db))) // once the floor has adapted
    expect(vad.stats.speechChunks / vad.stats.totalChunks).toBeLessThan(0.15)
  })
})

describe('VoiceActivityGate warm-up', () => {
  it('ignores the fade-in at capture start and does not open on the room after it', () => {
    // The real start of a mic capture: fade-in, then a quiet room around -45 dBFS.
    const start = [
      -97, -68, -55, -46, -37, -35, -38, -44, -46, -46, -42, -45, -49, -51, -47, -39, -42, -38, -38,
      -42, -37, -47, -53, -57
    ]
    const vad = new VoiceActivityGate()
    for (const db of start) expect(vad.process(chunk(db)).forward).toEqual([])
  })

  it('opens normally once settled and warmed up', () => {
    const vad = new VoiceActivityGate()
    for (let i = 0; i < 15; i++) vad.process(chunk(-60))
    vad.process(chunk(-20))
    expect(vad.process(chunk(-20)).event?.type).toBe('speech-start')
  })
})
