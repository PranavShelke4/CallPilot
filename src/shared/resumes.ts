/** Resumes: uploaded once, analysed by the AI, picked per session (Home > Resumes, wizard). */

export interface ResumeRole {
  company: string
  title: string
  /** As written, e.g. "2021 – present". */
  dates: string
  highlights: string[]
}

/** What the AI extracts from a resume (and the user can edit). */
export interface ResumeProfile {
  name: string
  headline: string
  /** Total years of professional experience (null if it can't be told). */
  yearsExperience: number | null
  skills: string[]
  roles: ResumeRole[]
  projects: string[]
  education: string
  /** First person, at most ~800 tokens: how the user would introduce themselves. */
  summary: string
}

export interface Resume extends ResumeProfile {
  id: string
  /** The name shown on the card (defaults to the person's name or the file name). */
  label: string
  fileName: string
  fileType: 'pdf' | 'docx' | 'text'
  /** The text parsed from the file (for review and as context). */
  parsedText: string
  isDefault: boolean
  createdAt: string
  /** When a session last used it; null if never. */
  lastUsedAt: string | null
  /** The analysis failed (no AI key, error): the profile is empty and can be retried. */
  analysisError: string | null
}

/** Fields the user can edit on a resume. */
export interface ResumePatch {
  label?: string | undefined
  headline?: string | undefined
  summary?: string | undefined
  skills?: string[] | undefined
}

/** Files accepted for resumes. */
export const RESUME_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md'] as const
export const MAX_RESUME_BYTES = 10 * 1024 * 1024
/** Rough token cap for the first-person summary (~4 characters per token). */
export const SUMMARY_MAX_TOKENS = 800

export const EMPTY_PROFILE: ResumeProfile = {
  name: '',
  headline: '',
  yearsExperience: null,
  skills: [],
  roles: [],
  projects: [],
  education: '',
  summary: ''
}

/** "3 days ago", "Never", … for the card's "last used". */
export function lastUsedLabel(iso: string | null, now = Date.now()): string {
  if (!iso) return 'Never used'
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000)
  if (days <= 0) return 'Used today'
  if (days === 1) return 'Used yesterday'
  if (days < 30) return `Used ${days} days ago`
  const months = Math.floor(days / 30)
  return months < 12 ? `Used ${months} mo ago` : `Used ${Math.floor(months / 12)} yr ago`
}
