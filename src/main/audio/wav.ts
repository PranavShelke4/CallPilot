import { closeSync, openSync, writeSync } from 'node:fs'
import { AUDIO_SAMPLE_RATE } from '@shared/audio'

/**
 * Streams mono PCM16 to a .wav file. The header is written with placeholder sizes and
 * patched on close, so the file grows as audio arrives.
 */
export class WavWriter {
  private fd: number | null
  private dataBytes = 0

  constructor(
    readonly path: string,
    private readonly sampleRate: number
  ) {
    this.fd = openSync(path, 'w')
    writeSync(this.fd, this.header(0))
  }

  write(pcm: Int16Array): void {
    if (this.fd === null) return
    const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    writeSync(this.fd, bytes)
    this.dataBytes += bytes.length
  }

  /** Patches the header with the final sizes. Returns the duration in seconds. */
  close(): number {
    if (this.fd === null) return 0
    writeSync(this.fd, this.header(this.dataBytes), 0, 44, 0)
    closeSync(this.fd)
    this.fd = null
    return this.dataBytes / 2 / this.sampleRate
  }

  private header(dataBytes: number): Buffer {
    const h = Buffer.alloc(44)
    h.write('RIFF', 0, 'ascii')
    h.writeUInt32LE(36 + dataBytes, 4)
    h.write('WAVE', 8, 'ascii')
    h.write('fmt ', 12, 'ascii')
    h.writeUInt32LE(16, 16) // fmt chunk size
    h.writeUInt16LE(1, 20) // PCM
    h.writeUInt16LE(1, 22) // mono
    h.writeUInt32LE(this.sampleRate, 24)
    h.writeUInt32LE(this.sampleRate * 2, 28) // byte rate
    h.writeUInt16LE(2, 32) // block align
    h.writeUInt16LE(16, 34) // bits per sample
    h.write('data', 36, 'ascii')
    h.writeUInt32LE(dataBytes, 40)
    return h
  }
}

/** PCM16 mono samples as a WAV file. */
export function encodeWav(samples: Int16Array, rate = AUDIO_SAMPLE_RATE): Uint8Array {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(data.length, 40)
  return new Uint8Array(Buffer.concat([h, data]))
}
