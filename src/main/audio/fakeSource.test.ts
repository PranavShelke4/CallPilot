import { describe, expect, it, vi } from 'vitest'
import type { AudioChunk, CaptureState } from '@shared/audio'
import { chunkAt, FakeAudioSource, readPcm16Wav } from './fakeSource'

function wav(samples: number[], rate = 16000, channels = 1): Buffer {
  const data = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2))
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * channels * 2, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

describe('fake system audio (dev only)', () => {
  it('reads PCM16 mono 16 kHz WAVs and rejects other formats', () => {
    expect(Array.from(readPcm16Wav(wav([1, -2, 3])))).toEqual([1, -2, 3])
    expect(() => readPcm16Wav(wav([1], 44100))).toThrow('PCM16 mono 16000 Hz')
    expect(() => readPcm16Wav(wav([1, 2], 16000, 2))).toThrow('PCM16 mono')
    expect(() => readPcm16Wav(Buffer.from('nope'))).toThrow('Not a WAV')
  })

  it('cuts 40 ms frames with levels, looping the file', () => {
    const pcm = new Int16Array(1000).fill(16384) // 62.5 ms at half scale
    const second = chunkAt(pcm, 1, 1, 0) // samples 640..1279, wrapping after 1000
    expect(second.pcm).toHaveLength(640)
    expect(second.rms).toBeCloseTo(0.5)
    expect(second.peak).toBeCloseTo(0.5)
    expect(second.source).toBe('system')
  })

  it('reports capturing, then one frame (and level) per 40 ms until stopped', async () => {
    vi.useFakeTimers()
    const chunks: AudioChunk[] = []
    const states: CaptureState[] = []
    const levels: number[] = []
    const source = new FakeAudioSource(
      new Int16Array(1600),
      (c) => chunks.push(c),
      (s) => states.push(s),
      (l) => levels.push(l.rms)
    )
    source.start()
    await vi.advanceTimersByTimeAsync(130)
    source.stop()
    await vi.advanceTimersByTimeAsync(500)
    expect(states).toEqual([{ state: 'capturing' }, { state: 'stopped' }])
    expect(chunks.map((c) => c.seq)).toEqual([0, 1, 2])
    expect(levels).toHaveLength(3)
    vi.useRealTimers()
  })
})
