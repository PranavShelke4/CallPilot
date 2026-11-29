/** Session mode and answer settings: shared by the prompt builder and (later) Settings. */

export const SESSION_MODES = ['interview', 'sales', 'client-meeting', 'general'] as const
export type SessionMode = (typeof SESSION_MODES)[number]

export const ANSWER_FORMATS = ['bullets', 'script-bullets', 'full-script'] as const
export type AnswerFormat = (typeof ANSWER_FORMATS)[number]

export const ANSWER_LENGTHS = ['short', 'medium', 'long'] as const
export type AnswerLength = (typeof ANSWER_LENGTHS)[number]

export const ANSWER_TONES = ['professional', 'friendly', 'confident', 'casual'] as const
export type AnswerTone = (typeof ANSWER_TONES)[number]

export interface AnswerSettings {
  length: AnswerLength
  format: AnswerFormat
  tone: AnswerTone
}

export const SESSION_MODE_LABELS: Record<SessionMode, string> = {
  interview: 'Interview',
  sales: 'Sales',
  'client-meeting': 'Client meeting',
  general: 'General'
}

export const ANSWER_FORMAT_LABELS: Record<AnswerFormat, string> = {
  bullets: 'Bullet points',
  'script-bullets': 'Script + bullets',
  'full-script': 'Full script'
}

/** Custom instructions longer than this are cut off. */
export const MAX_INSTRUCTIONS_CHARS = 20_000
