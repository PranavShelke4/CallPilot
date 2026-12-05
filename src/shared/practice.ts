/**
 * Practice (Home): an AI interviewer asks questions out loud for a planned session's company,
 * role and job description, listens to the spoken answers (the normal mic → speech-to-text
 * path), asks follow-ups, and ends with the Session Report's debrief.
 */

export const PRACTICE_MODES = ['behavioral', 'technical', 'mixed', 'rapid'] as const
export type PracticeMode = (typeof PRACTICE_MODES)[number]

export const PRACTICE_MODE_INFO: Record<PracticeMode, { label: string; description: string }> = {
  behavioral: {
    label: 'Behavioral',
    description: 'Experience and judgement questions; answer with STAR stories.'
  },
  technical: {
    label: 'Technical',
    description: 'Concepts, trade-offs and design, asked aloud; follow-ups probe depth.'
  },
  mixed: { label: 'Mixed', description: 'A realistic mix of behavioral and technical.' },
  rapid: {
    label: 'Rapid-fire',
    description: 'Short questions, quick answers, no follow-ups.'
  }
}

export const QUESTION_COUNTS = [3, 5, 8, 12] as const
export const DEFAULT_QUESTIONS: Record<PracticeMode, number> = {
  behavioral: 5,
  technical: 5,
  mixed: 5,
  rapid: 8
}

/** Follow-ups the interviewer may ask per main question. */
export const MAX_FOLLOW_UPS: Record<PracticeMode, number> = {
  behavioral: 1,
  technical: 2,
  mixed: 1,
  rapid: 0
}

/** Silence after the user's last words before the answer counts as finished (ms). */
export function answerGraceMs(mode: PracticeMode): number {
  return mode === 'rapid' ? 1500 : 3000
}

/** OpenAI text-to-speech voices (Settings › practice voice "openai:<name>"). */
export const OPENAI_VOICES = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer',
  'verse'
] as const
export type OpenAiVoice = (typeof OPENAI_VOICES)[number]

export type VoiceChoice =
  { kind: 'auto' } | { kind: 'openai'; name: OpenAiVoice } | { kind: 'system'; name: string }

/**
 * The practiceVoice setting: '' (auto: OpenAI's "alloy" when an OpenAI key is saved, else the
 * system's default voice), "openai:<voice>" or "system:<voice name>".
 */
export function parseVoice(value: string): VoiceChoice {
  if (value.startsWith('openai:')) {
    const name = value.slice(7)
    if ((OPENAI_VOICES as readonly string[]).includes(name)) {
      return { kind: 'openai', name: name as OpenAiVoice }
    }
  }
  if (value.startsWith('system:') && value.length > 7)
    return { kind: 'system', name: value.slice(7) }
  return { kind: 'auto' }
}

export interface PracticeStartInput {
  /** The planned (or past) session whose company, role and job description to use. */
  sessionId: string
  mode: PracticeMode
  /** Main questions (follow-ups not counted). */
  questions: number
  /** Keep the overlay on with live suggestions (Auto Answer) while practising. */
  liveSuggestions: boolean
}

export type PracticeStatus =
  | 'idle'
  /** Waiting for the interviewer's next line (the model). */
  | 'thinking'
  /** The Practice page is saying `current` out loud. */
  | 'speaking'
  /** The user's turn to answer. */
  | 'listening'
  /** Finishing: the report is being made. */
  | 'ending'
  | 'error'

export type InterviewerKind = 'question' | 'followup' | 'closing'

export interface PracticeLine {
  role: 'interviewer' | 'me'
  text: string
}

export interface PracticeState {
  status: PracticeStatus
  mode: PracticeMode
  /** The practice's own session (type mock); null when none is running. */
  sessionId: string | null
  /** The session it was set up from: "Company · Role". */
  title: string
  lines: PracticeLine[]
  /** The interviewer's current line (a new id each time it should be spoken). */
  current: { id: string; text: string; kind: InterviewerKind } | null
  /** Main question number (1-based) and how many there are. */
  questionNumber: number
  questionTotal: number
  /** What the user has said for the current question so far. */
  heard: string
  liveSuggestions: boolean
  error: string | null
  /** The last practice's session (its report opened). */
  lastSessionId: string | null
}

export const IDLE_PRACTICE: PracticeState = {
  status: 'idle',
  mode: 'behavioral',
  sessionId: null,
  title: '',
  lines: [],
  current: null,
  questionNumber: 0,
  questionTotal: 0,
  heard: '',
  liveSuggestions: false,
  error: null,
  lastSessionId: null
}

/** Splits text into sentences (speech synthesis cuts off very long utterances). */
export function speechChunks(text: string, max = 220): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g)
  if (!sentences) return []
  const chunks: string[] = []
  let current = ''
  for (const s of sentences.map((x) => x.trim()).filter(Boolean)) {
    if (current && current.length + s.length + 1 > max) {
      chunks.push(current)
      current = s
    } else {
      current = current ? `${current} ${s}` : s
    }
  }
  if (current) chunks.push(current)
  return chunks
}
