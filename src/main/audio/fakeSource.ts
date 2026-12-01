/**
 * Dev only: CALLPILOT_FAKE_AUDIO=<file.wav> replaces system-audio capture with that file,
 * looped and fed straight into the pipeline (voice gate, speech-to-text, question detection).
 * Tests exercise the whole path without playing anything through the speakers.
 * The file must be PCM16 mono 16 kHz, as written by the debug recorder.
 */
import { readFileSync } from 'node:fs'
import {
  AUDIO_CHUNK_SAMPLES,
  AUDIO_SAMPLE_RATE,
  type AudioChunk,
  type AudioLevel,
  type CaptureState
} from '@shared/audio'

/** Samples of a PCM16 mono WAV at `expectedRate`; throws for any other format. */
export function readPcm16Wav(buffer: Buffer, expectedRate = AUDIO_SAMPLE_RATE): Int16Array {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a WAV file')
  }
  let offset = 12
  let format: { channels: number; rate: number; bits: number; pcm: boolean } | null = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      format = {
        pcm: buffer.readUInt16LE(body) === 1,
        channels: buffer.readUInt16LE(body + 2),
        rate: buffer.readUInt32LE(body + 4),
        bits: buffer.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      if (
        !format?.pcm ||
        format.channels !== 1 ||
        format.bits !== 16 ||
        format.rate !== expectedRate
      ) {
        throw new Error(`Need PCM16 mono ${expectedRate} Hz WAV`)
      }
      const length = Math.min(size, buffer.length - body)
      const samples = new Int16Array(length >> 1)
      for (let i = 0; i < samples.length; i++) samples[i] = buffer.readInt16LE(body + i * 2)
      return samples
    }
    offset = body + size + (size & 1)
  }
  throw new Error('WAV has no data chunk')
}

/** 40 ms frame `index` of `pcm`, looping, with its level. */
export function chunkAt(
  pcm: Int16Array,
  index: number,
  seq: number,
  timestamp: number
): AudioChunk {
  const out = new Int16Array(AUDIO_CHUNK_SAMPLES)
  let sumSquares = 0
  let peak = 0
  for (let i = 0; i < out.length; i++) {
    const sample = pcm[(index * AUDIO_CHUNK_SAMPLES + i) % pcm.length] ?? 0
    out[i] = sample
    const v = Math.abs(sample) / 32768
    sumSquares += v * v
    if (v > peak) peak = v
  }
  return {
    source: 'system',
    seq,
    sampleRate: AUDIO_SAMPLE_RATE,
    pcm: out,
    rms: Math.sqrt(sumSquares / out.length),
    peak,
    timestamp
  }
}

/** Plays a WAV into the pipeline in real time (one frame per 40 ms, with its level) while started. */
export class FakeAudioSource {
  private timer: ReturnType<typeof setInterval> | null = null
  private index = 0
  private seq = 0

  constructor(
    private readonly pcm: Int16Array,
    private readonly onChunk: (chunk: AudioChunk) => void,
    private readonly onStatus: (state: CaptureState) => void,
    private readonly onLevel: (level: AudioLevel) => void = () => {}
  ) {}

  static fromFile(
    path: string,
    onChunk: (chunk: AudioChunk) => void,
    onStatus: (state: CaptureState) => void,
    onLevel?: (level: AudioLevel) => void
  ): FakeAudioSource {
    return new FakeAudioSource(readPcm16Wav(readFileSync(path)), onChunk, onStatus, onLevel)
  }

  start(): void {
    if (this.timer) return
    this.seq = 0
    // Report like the audio worker does: asynchronously, after the start command.
    setTimeout(() => this.onStatus({ state: 'capturing' }), 0)
    this.timer = setInterval(
      () => {
        const chunk = chunkAt(this.pcm, this.index++, this.seq++, Date.now())
        this.onChunk(chunk)
        this.onLevel({ source: chunk.source, rms: chunk.rms, peak: chunk.peak })
      },
      (AUDIO_CHUNK_SAMPLES / AUDIO_SAMPLE_RATE) * 1000
    )
  }

  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
    setTimeout(() => this.onStatus({ state: 'stopped' }), 0)
  }
}
