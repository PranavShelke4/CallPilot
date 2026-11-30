/**
 * Resume analysis: the prompt for the AI and a strict, forgiving reader for its JSON reply.
 */
import { z } from 'zod'
import { EMPTY_PROFILE, SUMMARY_MAX_TOKENS, type ResumeProfile } from '@shared/resumes'

/** Resume text sent to the model (long resumes are cut; the start matters most). */
export const MAX_RESUME_CHARS = 24_000

export const RESUME_SYSTEM = `You read a resume and return its details as JSON. Use only what the resume says: never invent employers, dates, numbers or skills.

Reply with only a JSON object, no other text:
{
  "name": "the person's full name",
  "headline": "one line, e.g. Senior Backend Engineer, payments and data",
  "yearsExperience": years of professional experience: add up the roles' dates ("present" means today); null only if the resume has no dates,
  "skills": ["up to 25 skills, most important first, short names"],
  "roles": [{ "company": "", "title": "", "dates": "as written", "highlights": ["achievements, each one line"] }],
  "projects": ["notable projects, one line each"],
  "education": "degrees and schools on one line",
  "summary": "first person, as the candidate would introduce themselves in an interview: who they are, what they've done, strengths, with specific numbers from the resume. At most ${SUMMARY_MAX_TOKENS} tokens."
}`

export function buildResumeMessages(
  text: string,
  today = new Date()
): { role: 'user'; content: string }[] {
  const clipped = text.length > MAX_RESUME_CHARS ? `${text.slice(0, MAX_RESUME_CHARS)}\n[…]` : text
  const now = today.toISOString().slice(0, 7)
  return [{ role: 'user', content: `Today is ${now}.\n\nResume:\n"""\n${clipped}\n"""` }]
}

const str = z.string().catch('')
const strList = z
  .array(z.unknown())
  .catch([])
  .transform((xs) =>
    xs
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.trim())
      .filter(Boolean)
  )

const schema = z.object({
  name: str,
  headline: str,
  yearsExperience: z
    .union([z.number(), z.string(), z.null()])
    .catch(null)
    .transform((v) => {
      const n = typeof v === 'string' ? Number.parseFloat(v) : v
      return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 70
        ? Math.round(n * 10) / 10
        : null
    }),
  skills: strList,
  roles: z
    .array(
      z
        .object({
          company: str,
          title: str,
          dates: str,
          highlights: strList
        })
        .catch({ company: '', title: '', dates: '', highlights: [] })
    )
    .catch([])
    .transform((rs) => rs.filter((r) => r.company || r.title)),
  projects: strList,
  education: z
    .union([z.string(), z.array(z.string())])
    .catch('')
    .transform((e) => (Array.isArray(e) ? e.join('; ') : e)),
  summary: str
})

/** Reads the model's reply (tolerates code fences, extra text and missing fields). */
export function parseResumeReply(reply: string): ResumeProfile {
  const match = /\{[\s\S]*\}/.exec(reply)
  if (!match) throw new Error('The AI reply had no JSON')
  let raw: unknown
  try {
    raw = JSON.parse(match[0])
  } catch {
    throw new Error('The AI reply was not valid JSON')
  }
  const parsed = schema.parse(raw)
  const unique = (xs: string[]) => [...new Map(xs.map((x) => [x.toLowerCase(), x])).values()]
  return {
    ...EMPTY_PROFILE,
    ...parsed,
    name: parsed.name.trim(),
    headline: parsed.headline.trim(),
    skills: unique(parsed.skills).slice(0, 40),
    summary: clipTokens(parsed.summary.trim(), SUMMARY_MAX_TOKENS)
  }
}

/** Cuts text to about `tokens` tokens (~4 characters each), at a sentence end if possible. */
export function clipTokens(text: string, tokens: number): string {
  const max = tokens * 4
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const end = cut.lastIndexOf('. ')
  return end > max * 0.6 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`
}
