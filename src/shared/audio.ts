/** Audio capture types shared by the audio worker (renderer) and main. */

/**
 * The two streams are kept separate so the transcript can label speakers:
 * 'system' = what plays through the speakers (the other people: "Them"),
 * 'mic' = your microphone ("Me").
 */
export const AUDIO_SOURCES = ['system', 'mic'] as const
export type AudioSource = (typeof AUDIO_SOURCES)[number]

export const SPEAKER_LABELS: Record<AudioSource, string> = { system: 'Them', mic: 'Me' }

export const AUDIO_SAMPLE_RATE = 16_000
export const AUDIO_CHUNK_MS = 40
export const AUDIO_CHUNK_SAMPLES = (AUDIO_SAMPLE_RATE * AUDIO_CHUNK_MS) / 1000 // 640
/** The worklet reports each source's level this often, separately from the frames. */
export const AUDIO_LEVEL_MS = 50
export const AUDIO_LEVEL_SAMPLES = (AUDIO_SAMPLE_RATE * AUDIO_LEVEL_MS) / 1000 // 800

/** Whole frames that cover `ms` of audio (at least one). */
export const chunksFor = (ms: number): number => Math.max(1, Math.round(ms / AUDIO_CHUNK_MS))

/** Worker -> main frame stream for each source ("Them" = system audio, "Me" = mic). */
export const AUDIO_FRAME_STREAMS = { system: 'audio:them', mic: 'audio:me' } as const

/** One 40 ms frame of mono 16 kHz PCM16 audio. */
export interface AudioChunk {
  source: AudioSource
  /** Increments per chunk within one capture; gaps mean dropped chunks. */
  seq: number
  sampleRate: number
  pcm: Int16Array
  /** Linear RMS and peak of the chunk, 0..1, for level meters and voice detection. */
  rms: number
  peak: number
  /** Wall-clock time (ms since epoch) when the chunk was completed. */
  timestamp: number
}

export type CaptureErrorCode =
  | 'no-audio' // no device / the stream has no audio track
  | 'denied' // capture was refused (OS privacy settings for the mic)
  | 'device-busy' // the OS couldn't open the device
  | 'device-changed' // default device changed: restart to follow it
  | 'ended' // the capture stopped on its own (device unplugged)
  | 'worklet-failed' // the audio processing module failed to load
  | 'worker-crashed' // the audio worker window crashed
  | 'unknown'

export type CaptureState =
  | { state: 'capturing' }
  | { state: 'stopped' }
  | { state: 'failed'; code: CaptureErrorCode; detail?: string | undefined }

/** Status report from the audio worker for one stream. */
export type CaptureStatus = CaptureState & { source: AudioSource }

const SHARED_MESSAGES: Partial<Record<CaptureErrorCode, string>> = {
  'worklet-failed': 'The audio processor failed to start.',
  'worker-crashed': 'The audio capture process crashed.',
  unknown: 'Audio capture failed.'
}

const SOURCE_MESSAGES: Record<AudioSource, Partial<Record<CaptureErrorCode, string>>> = {
  system: {
    'no-audio': 'No audio output device found, so meeting audio cannot be captured.',
    denied: 'System audio capture was refused.',
    'device-busy': 'The audio output device could not be opened.',
    'device-changed': 'The audio output device changed.',
    ended: 'System audio capture stopped unexpectedly.'
  },
  mic: {
    'no-audio': 'No microphone found.',
    denied:
      'Microphone access is blocked. Turn it on in Windows Settings > Privacy & security > Microphone.',
    'device-busy':
      'The microphone could not be opened. It may be blocked in Windows privacy settings or in use by another app.',
    'device-changed': 'The microphone changed.',
    ended: 'The microphone stopped (was it unplugged?).'
  }
}

export function captureErrorMessage(source: AudioSource, code: CaptureErrorCode): string {
  return SOURCE_MESSAGES[source][code] ?? SHARED_MESSAGES[code] ?? 'Audio capture failed.'
}

/** Audio level for meters: worker -> main every 50 ms ("audio:level"), then main -> overlay. */
export interface AudioLevel {
  source: AudioSource
  rms: number
  peak: number
}

/** Main -> audio worker. */
export type AudioControl =
  | { command: 'start'; source: AudioSource; deviceId?: string | null | undefined }
  | { command: 'stop'; source: AudioSource }

/** Mic availability for the overlay's mute button. */
export interface MicState {
  /** "Capture my mic" is on. */
  enabled: boolean
  muted: boolean
}

/**
 * What each source is doing, for the overlay's source buttons:
 * capturing (red dot), reconnecting (amber: starting, capture retrying or speech-to-text
 * reconnecting), muted (grey), off (grey: not listening, or the mic is turned off).
 */
export type SourceState = 'capturing' | 'reconnecting' | 'muted' | 'off'
export type AudioSourceStates = Record<AudioSource, SourceState>

/**
 * Echo guard: the mic is picking up the meeting from the speakers. Those "Me" frames are
 * dropped (not transcribed or billed) and the overlay suggests headphones.
 */
export interface EchoState {
  detected: boolean
}

/** Result of saving the debug recorder's last 30 seconds. */
export interface DebugRecordingResult {
  files: { source: AudioSource; path: string; seconds: number }[]
}
