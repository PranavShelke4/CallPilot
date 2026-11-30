import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeWav, WavWriter } from './wav'

describe('WavWriter', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'callpilot-wav-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('writes a valid mono 16 kHz PCM16 file with patched sizes', () => {
    const path = join(dir, 'test.wav')
    const w = new WavWriter(path, 16_000)
    w.write(Int16Array.of(0, 1000, -1000, 32767))
    w.write(Int16Array.of(-32768, 5))
    expect(w.close()).toBeCloseTo(6 / 16_000)

    const f = readFileSync(path)
    expect(f.length).toBe(44 + 12)
    expect(f.toString('ascii', 0, 4)).toBe('RIFF')
    expect(f.readUInt32LE(4)).toBe(36 + 12)
    expect(f.toString('ascii', 8, 16)).toBe('WAVEfmt ')
    expect(f.readUInt16LE(20)).toBe(1) // PCM
    expect(f.readUInt16LE(22)).toBe(1) // mono
    expect(f.readUInt32LE(24)).toBe(16_000)
    expect(f.readUInt16LE(34)).toBe(16) // bits
    expect(f.toString('ascii', 36, 40)).toBe('data')
    expect(f.readUInt32LE(40)).toBe(12)
    expect(f.readInt16LE(44 + 2)).toBe(1000)
    expect(f.readInt16LE(44 + 8)).toBe(-32768)
  })

  it('writes a subarray view correctly', () => {
    const path = join(dir, 'view.wav')
    const w = new WavWriter(path, 16_000)
    w.write(Int16Array.of(1, 2, 3, 4).subarray(2))
    w.close()
    const f = readFileSync(path)
    expect([f.readInt16LE(44), f.readInt16LE(46)]).toEqual([3, 4])
  })
})

describe('encodeWav', () => {
  it('writes a 16-bit mono PCM header and the samples', () => {
    const wav = Buffer.from(encodeWav(new Int16Array([0, 1000, -1000]), 16000))
    expect(wav.length).toBe(44 + 6)
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(36 + 6)
    expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ')
    expect(wav.readUInt16LE(20)).toBe(1) // PCM
    expect(wav.readUInt16LE(22)).toBe(1) // mono
    expect(wav.readUInt32LE(24)).toBe(16000)
    expect(wav.readUInt32LE(28)).toBe(32000)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(wav.readUInt32LE(40)).toBe(6)
    expect(wav.readInt16LE(46)).toBe(1000)
    expect(wav.readInt16LE(48)).toBe(-1000)
  })
})
