/**
 * The learned voice profile: preferences summarised from the user's feedback (👍 / 👎, Shorter /
 * Expand clicks, answers edited in the Report). The answer prompt's static prefix states them
 * from the next session on.
 */

export const LEARNED_LENGTHS = ['shorter', 'as-is', 'longer'] as const
export type LearnedLength = (typeof LEARNED_LENGTHS)[number]

export interface VoicePreferences {
  /** Shorter or longer than the length setting gives, or as it is. */
  length: LearnedLength
  /** How answers should sound, in a few words ("plain and direct, first person"). */
  tone: string
  /** Phrases to use, and to avoid (at most MAX_LEARNED_PHRASES each). */
  use: string[]
  avoid: string[]
  /** How many feedback signals it was summarised from, and when. */
  basedOn: number
  updatedAt: string
}

export const MAX_LEARNED_PHRASES = 8
/** A new summary after this many new signals. */
export const SUMMARY_EVERY = 10

/** The prompt's lines for learned preferences; '' when there is nothing to say. */
export function learnedRules(p: VoicePreferences | null | undefined): string {
  if (!p) return ''
  const lines: string[] = []
  if (p.length === 'shorter')
    lines.push('- They prefer answers a bit shorter than the length rule gives.')
  if (p.length === 'longer')
    lines.push('- They prefer answers a bit fuller than the length rule gives.')
  if (p.tone.trim()) lines.push(`- Tone they like: ${p.tone.trim()}.`)
  if (p.use.length)
    lines.push(
      `- Phrases they like (use where they fit): ${p.use.map((x) => `“${x}”`).join(', ')}.`
    )
  if (p.avoid.length)
    lines.push(`- Phrases they dislike (avoid): ${p.avoid.map((x) => `“${x}”`).join(', ')}.`)
  return lines.join('\n')
}
