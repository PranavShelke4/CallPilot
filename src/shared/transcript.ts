/** Live transcript types shared by main and the overlay. */

/** 'them' = the meeting audio (system), 'me' = your microphone. */
export type Speaker = 'them' | 'me'

export interface TranscriptSegment {
  id: string
  speaker: Speaker
  text: string
  /** Wall-clock times (ms since epoch), comparable across both speakers. */
  start: number
  end: number
  /** False while the speaker is still mid-utterance (text may still change). */
  isFinal: boolean
  /**
   * Words of `text` the provider has confirmed (final); the rest is interim and may still
   * change. Equal to the word count once isFinal.
   */
  finalWords?: number | undefined
  /** Order of the turn in the session, both speakers counted together (TurnManager). */
  turnIndex?: number | undefined
  /** speech_end: wall-clock end of the turn's last word (providers with turn detection). */
  speechEndAt?: number | undefined
  /** eot_received: when the provider's end-of-turn arrived (wall clock). */
  eotReceivedAt?: number | undefined
}

/** One turn in the TurnManager's ordered transcript. */
export interface Turn {
  turnIndex: number
  speaker: Speaker
  text: string
  start: number
  end: number
  final: boolean
}

/** Turn lifecycle (main): drafting on 'eager', cancelling on 'resumed', committing on 'end'. */
export type TurnEvent =
  | { type: 'start'; speaker: Speaker; turnIndex: number }
  | { type: 'eager'; speaker: Speaker; turnIndex: number; text: string; speechEndAt: number }
  | { type: 'resumed'; speaker: Speaker; turnIndex: number }
  | {
      type: 'end'
      speaker: Speaker
      turnIndex: number
      text: string
      start: number
      end: number
      speechEndAt: number | null
      eotReceivedAt: number | null
    }

/** `transcript:update` payload (main -> overlay). */
export type TranscriptUpdate =
  | { type: 'upsert'; segment: TranscriptSegment }
  /** A segment that never produced final text (only partials) was dropped. */
  | { type: 'remove'; id: string }
  | { type: 'reset'; sessionId: string }

/** Transcription status for the UI. */
export type TranscriptionStatus =
  | { state: 'off'; reason: 'not-listening' }
  /** `provider` = display name of the selected speech-to-text service. */
  | { state: 'off'; reason: 'no-key'; provider: string }
  | { state: 'connecting' | 'live' | 'reconnecting' }
  | { state: 'error'; message: string }

/** Languages offered in Settings (Deepgram Nova-3 codes). 'multi' = auto-detect, mixed. */
export const TRANSCRIPTION_LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'multi', label: 'Multilingual (auto-detect)' },
  { code: 'hinglish', label: 'Hinglish (Hindi + English)' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'hi', label: 'Hindi' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'ja', label: 'Japanese' }
]

/**
 * How long Them must be quiet before their turn counts as finished, for the turn sensitivity
 * setting (0 = patient, 1 = quick): 1,400 ms down to 400 ms (800 ms in the middle).
 */
export function turnSilenceMs(sensitivity: number): number {
  const s = Math.min(1, Math.max(0, sensitivity))
  return Math.round(1400 - s * 1000)
}
