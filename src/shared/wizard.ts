/**
 * The session wizard (SPEC B4): basics, resume, job description / deal context, style.
 * Shared by the wizard window, main (saving, starting) and the prompt.
 */
import type { AnswerFormat, AnswerLength, AnswerTone, SessionMode } from './answers'
import type { CodingLanguage } from './coding'
import type { SessionType } from './home'
import type { LlmProviderId } from './llmModels'

export const WIZARD_STEPS = ['Basics', 'Resume', 'Job description', 'Style'] as const

/** Sales and client calls get "Deal context" instead of a job description. */
export function isDealType(type: SessionType): boolean {
  return type === 'sales' || type === 'client'
}

/** The resume is required for these. */
export function needsResume(type: SessionType): boolean {
  return type === 'interview'
}

/** The answer prompt's mode for a session type. */
export function modeForType(type: SessionType): SessionMode {
  switch (type) {
    case 'interview':
    case 'mock':
      return 'interview'
    case 'sales':
      return 'sales'
    case 'client':
      return 'client-meeting'
    default:
      return 'general'
  }
}

export const ROUND_TYPES = [
  'Phone screen',
  'Recruiter call',
  'Technical',
  'Coding',
  'System design',
  'Behavioral',
  'Hiring manager',
  'Case study',
  'Onsite',
  'Final',
  'Other'
] as const

export interface Interviewer {
  name: string
  /** Optional LinkedIn profile URL. */
  linkedin: string
}

/** Session languages (BCP-47 codes); speech-to-text uses the closest one it supports. */
export const SESSION_LANGUAGES: readonly { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'multi', label: 'Multilingual (auto-detect)' },
  { code: 'hinglish', label: 'Hinglish (Hindi + English)' },
  { code: 'hi', label: 'Hindi' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'ja', label: 'Japanese' },
  { code: 'zh', label: 'Chinese (Mandarin)' },
  { code: 'ko', label: 'Korean' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
  { code: 'tr', label: 'Turkish' },
  { code: 'pl', label: 'Polish' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'sv', label: 'Swedish' },
  { code: 'no', label: 'Norwegian' },
  { code: 'da', label: 'Danish' },
  { code: 'fi', label: 'Finnish' },
  { code: 'cs', label: 'Czech' },
  { code: 'sk', label: 'Slovak' },
  { code: 'hu', label: 'Hungarian' },
  { code: 'ro', label: 'Romanian' },
  { code: 'bg', label: 'Bulgarian' },
  { code: 'el', label: 'Greek' },
  { code: 'he', label: 'Hebrew' },
  { code: 'id', label: 'Indonesian' },
  { code: 'ms', label: 'Malay' },
  { code: 'th', label: 'Thai' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'tl', label: 'Filipino (Tagalog)' },
  { code: 'bn', label: 'Bengali' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'mr', label: 'Marathi' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ur', label: 'Urdu' },
  { code: 'fa', label: 'Persian' },
  { code: 'sw', label: 'Swahili' },
  { code: 'ca', label: 'Catalan' },
  { code: 'hr', label: 'Croatian' },
  { code: 'sr', label: 'Serbian' },
  { code: 'sl', label: 'Slovenian' },
  { code: 'lt', label: 'Lithuanian' },
  { code: 'lv', label: 'Latvian' }
]

// --- Step 3: job description / deal ----------------------------------------------------------

export interface JdAnalysis {
  mustHave: string[]
  niceToHave: string[]
  responsibilities: string[]
  seniority: string
  keywords: string[]
}

export const EMPTY_JD: JdAnalysis = {
  mustHave: [],
  niceToHave: [],
  responsibilities: [],
  seniority: '',
  keywords: []
}

export interface DealContext {
  prospectCompany: string
  contact: string
  painPoints: string[]
  offer: string
  pricingNotes: string
  objections: string[]
}

export const EMPTY_DEAL: DealContext = {
  prospectCompany: '',
  contact: '',
  painPoints: [],
  offer: '',
  pricingNotes: '',
  objections: []
}

// --- Step 4: style -------------------------------------------------------------------------

export const DEPTHS = ['concise', 'standard', 'expert'] as const
export type Depth = (typeof DEPTHS)[number]
export const DEPTH_LABELS: Record<Depth, string> = {
  concise: 'Concise',
  standard: 'Standard',
  expert: 'Expert'
}
export const DEPTH_LENGTH: Record<Depth, AnswerLength> = {
  concise: 'short',
  standard: 'medium',
  expert: 'long'
}

export const LANES = ['fast', 'balanced', 'quality'] as const
export type ModelLane = (typeof LANES)[number]
export const LANE_LABELS: Record<ModelLane, string> = {
  fast: 'Fast',
  balanced: 'Balanced',
  quality: 'Quality'
}

/** The model for a lane, per provider. */
export const LANE_MODELS: Record<LlmProviderId, Record<ModelLane, string>> = {
  anthropic: {
    fast: 'claude-haiku-5-5',
    balanced: 'claude-sonnet-5-5',
    quality: 'claude-opus-5-5'
  },
  openai: { fast: 'gpt-6.1-terra', balanced: 'gpt-6.2-sol', quality: 'gpt-6.2-astra' },
  gemini: {
    fast: 'gemini-3.5-flash-lite',
    balanced: 'gemini-3.8-flash',
    quality: 'gemini-4-carbon'
  },
  groq: {
    fast: 'llama-3.1-8b-instant',
    balanced: 'openai/gpt-oss-20b',
    quality: 'openai/gpt-oss-120b'
  },
  cerebras: { fast: 'gpt-oss-120b', balanced: 'qwen-3.8-27b', quality: 'gpt-oss-120b' }
}

export const MAX_SESSION_INSTRUCTIONS = 20_000

export interface SessionStyle {
  format: AnswerFormat
  depth: Depth
  tone: AnswerTone
  codingLanguage: CodingLanguage
  autoAnswer: boolean
  lane: ModelLane
  instructions: string
}

export const DEFAULT_STYLE: SessionStyle = {
  format: 'bullets',
  depth: 'standard',
  tone: 'professional',
  codingLanguage: 'python',
  autoAnswer: false,
  lane: 'balanced',
  instructions: ''
}

/**
 * A sample answer in the chosen style, for the wizard's live preview (no AI call: it shows
 * the shape, not real content).
 */
export function sampleAnswer(
  style: Pick<SessionStyle, 'format' | 'depth' | 'tone'>,
  type: SessionType
): string {
  const question = isDealType(type)
    ? 'Why should we pick you over our current vendor?'
    : 'Tell me about a project you are proud of.'
  const open: Record<AnswerTone, string> = {
    professional: 'The project I am proudest of is',
    friendly: 'Sure! One I really enjoyed was',
    confident: 'Easily:',
    casual: 'Oh, definitely'
  }
  const dealOpen: Record<AnswerTone, string> = {
    professional: 'The main difference is',
    friendly: 'Great question! The big difference is',
    confident: 'Simply put:',
    casual: 'Honestly,'
  }
  const lead = isDealType(type)
    ? `${dealOpen[style.tone]} we cut your onboarding from weeks to days.`
    : `${open[style.tone]} the billing migration to Postgres, with zero downtime.`
  const points = isDealType(type)
    ? [
        'Setup in under a week, with a named engineer',
        'Pricing per active seat, so you only pay for usage',
        'SOC 2 Type II, and SSO included',
        'Two customers your size switched last quarter'
      ]
    : [
        'Dual writes behind a flag, then a checked backfill',
        'p95 latency stayed flat during the cut-over',
        'Rolled out per tenant with a one-click rollback',
        'Saved about $40k a year in licences'
      ]
  const n = style.depth === 'concise' ? 2 : style.depth === 'standard' ? 3 : 4
  const bullets = points
    .slice(0, n)
    .map(
      (p) =>
        `- **${p.split(',')[0]}**${p.includes(',') ? `,${p.split(',').slice(1).join(',')}` : ''}`
    )
  const script =
    style.depth === 'concise'
      ? lead
      : `${lead} ${isDealType(type) ? 'Most teams are live in a week, and you only pay for active seats.' : 'We ran both databases side by side, moved tenants one at a time, and kept a rollback ready the whole way.'}`
  const body =
    style.format === 'bullets'
      ? [lead, '', ...bullets]
      : style.format === 'script-bullets'
        ? [`*Say:* ${script}`, '', ...bullets]
        : [
            script,
            ...(style.depth === 'expert'
              ? ['', bullets.map((b) => b.replace(/^- /, '')).join(' ')]
              : [])
          ]
  return [`> ${question}`, '', ...body].join('\n')
}

/** Speech-to-text language for a session language (its own code if supported, else auto-detect). */
export function sttLanguage(code: string, supported: readonly string[]): string {
  if (supported.includes(code)) return code
  return supported.includes('multi') ? 'multi' : 'en'
}

/**
 * The planned session's details as reference text for the answer prompt: round, interviewers,
 * the analysed job description or the deal.
 */
export function sessionContextText(input: {
  round?: string | undefined
  interviewers?: Interviewer[] | undefined
  jd?: JdAnalysis | null | undefined
  deal?: DealContext | null | undefined
}): string {
  const lines: string[] = []
  const list = (label: string, xs: string[] | undefined) => {
    if (xs?.length) lines.push(`${label}: ${xs.join('; ')}`)
  }
  if (input.round?.trim()) lines.push(`Round: ${input.round.trim()}`)
  const people = (input.interviewers ?? []).map((i) => i.name.trim()).filter(Boolean)
  if (people.length) lines.push(`Interviewer(s): ${people.join(', ')}`)
  const jd = input.jd
  if (jd) {
    if (jd.seniority) lines.push(`Seniority: ${jd.seniority}`)
    list('Must have', jd.mustHave)
    list('Nice to have', jd.niceToHave)
    list('Responsibilities', jd.responsibilities)
    list('Keywords to use', jd.keywords)
  }
  const deal = input.deal
  if (deal) {
    if (deal.prospectCompany.trim()) lines.push(`Prospect: ${deal.prospectCompany.trim()}`)
    if (deal.contact.trim()) lines.push(`Contact: ${deal.contact.trim()}`)
    list('Their pain points', deal.painPoints)
    if (deal.offer.trim()) lines.push(`Our offer: ${deal.offer.trim()}`)
    if (deal.pricingNotes.trim()) lines.push(`Pricing notes: ${deal.pricingNotes.trim()}`)
    list('Expected objections', deal.objections)
  }
  return lines.join('\n')
}

/** Phrases longer than this aren't useful boost terms ("5+ years building payment systems"). */
const MAX_TERM_WORDS = 3

/**
 * Speech-to-text boost terms from a planned session (its prep pack inputs): company and
 * prospect names, interviewers and contacts, JD keywords, short must-have / nice-to-have
 * skills, and the role. Most specific first; duplicates and long phrases dropped.
 */
export function prepVocabulary(input: {
  company?: string | undefined
  role?: string | undefined
  interviewers?: Interviewer[] | undefined
  jd?: JdAnalysis | null | undefined
  deal?: DealContext | null | undefined
}): string[] {
  const candidates = [
    input.company,
    input.deal?.prospectCompany,
    ...(input.interviewers ?? []).map((i) => i.name),
    input.deal?.contact,
    ...(input.jd?.keywords ?? []),
    ...(input.jd?.mustHave ?? []),
    ...(input.jd?.niceToHave ?? []),
    input.role
  ]
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of candidates) {
    const term = (raw ?? '').trim().replace(/\s+/g, ' ')
    if (!term || term.split(' ').length > MAX_TERM_WORDS) continue
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(term)
  }
  return out
}
