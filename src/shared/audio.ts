/** Audio capture types shared by the audio worker (renderer) and main. */

/** 'system' = what plays through the speakers, i.e. the other people in the meeting. */
export type AudioSource = 'system'

export const AUDIO_SAMPLE_RATE = 16_000
export const AUDIO_CHUNK_MS = 100
export const AUDIO_CHUNK_SAMPLES = (AUDIO_SAMPLE_RATE * AUDIO_CHUNK_MS) / 1000 // 1600

/** One 100 ms block of mono 16 kHz PCM16 audio. */
export interface AudioChunk {
  source: AudioSource
  /** Increments per chunk within one capture; gaps mean dropped chunks. */
  seq: number
  sampleRate: number
  pcm: Int16Array
  /** Linear RMS and peak of the chunk, 0..1, for level meters. */
  rms: number
  peak: number
  /** Wall-clock time (ms since epoch) when the chunk was completed. */
  timestamp: number
}

export type CaptureErrorCode =
  | 'no-audio' // no output device / the stream has no audio track
  | 'denied' // capture was refused
  | 'device-busy' // the OS couldn't open the device
  | 'device-changed' // default output device changed: restart to follow it
  | 'ended' // the capture stopped on its own
  | 'worklet-failed' // the audio processing module failed to load
  | 'worker-crashed' // the audio worker window crashed
  | 'unknown'

export type CaptureStatus =
  | { state: 'capturing' }
  | { state: 'stopped' }
  | { state: 'failed'; code: CaptureErrorCode; detail?: string | undefined }

export const CAPTURE_ERROR_MESSAGES: Record<CaptureErrorCode, string> = {
  'no-audio': 'No audio output device found, so meeting audio cannot be captured.',
  denied: 'System audio capture was refused.',
  'device-busy': 'The audio device could not be opened.',
  'device-changed': 'The audio output device changed.',
  ended: 'System audio capture stopped unexpectedly.',
  'worklet-failed': 'The audio processor failed to start.',
  'worker-crashed': 'The audio capture process crashed.',
  unknown: 'System audio capture failed.'
}

/** Audio level for meters (main -> overlay). */
export interface AudioLevel {
  source: AudioSource
  rms: number
  peak: number
}
