/**
 * AudioWorklet processor: mono downmix -> 16 kHz resample -> PCM16, posted to the page as
 * 40 ms frames (640 samples, each with its own RMS and peak for the voice gate), plus a
 * separate RMS/peak level every 50 ms for the meters.
 *
 * Runs on the audio rendering thread. Bundled by Vite (`?worker&url`), so it can import
 * the DSP module.
 */
import { AUDIO_CHUNK_SAMPLES, AUDIO_LEVEL_SAMPLES, AUDIO_SAMPLE_RATE } from '@shared/audio'
import { Chunker, downmixInto, LevelMeter, Resampler, type WorkletMessage } from '@shared/dsp'

// AudioWorkletGlobalScope is not in TypeScript's DOM lib.
declare const sampleRate: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void

export const PROCESSOR_NAME = 'callpilot-pcm16'

class Pcm16Processor extends AudioWorkletProcessor {
  private readonly mono = new Float32Array(128)
  private readonly resampler = new Resampler(sampleRate, AUDIO_SAMPLE_RATE)
  private readonly chunker = new Chunker(AUDIO_CHUNK_SAMPLES, (chunk) => {
    const message: WorkletMessage = { type: 'frame', ...chunk }
    this.port.postMessage(message, [chunk.pcm.buffer])
  })
  private readonly meter = new LevelMeter(AUDIO_LEVEL_SAMPLES, (level) => {
    const message: WorkletMessage = { type: 'level', ...level }
    this.port.postMessage(message)
  })
  private readonly emit = (sample: number) => {
    this.chunker.push(sample)
    this.meter.push(sample)
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0]
    const frames = channels?.[0]?.length ?? 128
    if (frames > this.mono.length) return true // never happens (render quantum is 128)
    downmixInto(channels ?? [], this.mono, frames)
    this.resampler.process(this.mono, frames, this.emit)
    return true // keep running until disconnected
  }
}

registerProcessor(PROCESSOR_NAME, Pcm16Processor)
