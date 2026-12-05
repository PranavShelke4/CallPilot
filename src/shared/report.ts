/**
 * The Session Report (opens on End): summary, key questions, my answers, action items, a
 * follow-up email, the debrief (scores and tips) and the transcript with answer cards inline.
 */
import type { SessionMode } from './answers'
import type { SessionDetail } from './sessions'

export interface ActionItem {
  task: string
  /** "Me", "Them" or a name; '' when nobody was named. */
  owner: string
  /** YYYY-MM-DD when a date was said (or follows from one), else ''. */
  due: string
  /** The date as it was said ("next Friday"), or ''. */
  dueText: string
}

/** The four debrief scores, each 1–5. */
export const SCORE_KEYS = ['relevance', 'structure', 'specificity', 'conciseness'] as const
export type ScoreKey = (typeof SCORE_KEYS)[number]

export const SCORE_LABELS: Record<ScoreKey, string> = {
  relevance: 'Relevance',
  structure: 'Structure (STAR)',
  specificity: 'Specificity',
  conciseness: 'Conciseness'
}

/** One question they asked and what I actually said, scored. */
export interface AnswerDebrief extends Record<ScoreKey, number> {
  question: string
  /** The gist of what I said, in a line or two ("Not answered" if nothing). */
  myAnswer: string
  /** One concrete way to make this answer better. */
  tip: string
}

export interface SessionReport {
  /** 5–8 short bullets. */
  summary: string[]
  keyQuestions: string[]
  actionItems: ActionItem[]
  /** Thank-you (interview) or recap (sales, meetings) email draft. */
  email: { subject: string; body: string }
  /** Sales: the proposed next step; '' otherwise. */
  nextStep: string
  debrief: {
    answers: AnswerDebrief[]
    /** Overall readiness, 0–100. */
    readiness: number
    /** The top 3 things to practise. */
    practise: string[]
  }
  model: string
  /** ISO time. */
  generatedAt: string
}

export type ReportStatus = 'none' | 'generating' | 'ready' | 'error'

/** What HubSpot sync did (kept on the session so it isn't done twice by accident). */
export interface HubSpotSyncInfo {
  /** ISO time. */
  syncedAt: string
  contactId: string
  dealId: string
  noteId: string
  taskIds: string[]
}

/** What the Report window loads. */
export interface ReportBundle {
  detail: SessionDetail
  status: ReportStatus
  report: SessionReport | null
  error: string | null
  hubspot: HubSpotSyncInfo | null
  /** Saving edits and answers needs the database. */
  saved: boolean
}

/** Sales sessions can sync to HubSpot. */
export const canSyncHubSpot = (mode: SessionMode): boolean => mode === 'sales'

/** What the email is called for the session type. */
export function emailLabel(mode: SessionMode): string {
  if (mode === 'interview') return 'Thank-you email'
  if (mode === 'sales') return 'Recap email'
  return 'Follow-up email'
}

/** Mean of the four scores, one decimal. */
export function answerScore(a: Pick<AnswerDebrief, ScoreKey>): number {
  const sum = SCORE_KEYS.reduce((n, k) => n + a[k], 0)
  return Math.round((sum / SCORE_KEYS.length) * 10) / 10
}

export function actionItemText(item: ActionItem): string {
  const due = item.dueText || item.due
  return [item.task, item.owner, due].filter(Boolean).join(' — ')
}

export function emailText(email: SessionReport['email']): string {
  return email.subject ? `Subject: ${email.subject}\n\n${email.body}` : email.body
}

export type TranscriptRow =
  | { kind: 'line'; speaker: 'them' | 'me'; text: string; startMs: number }
  | { kind: 'answer'; index: number }

/**
 * The transcript with each answer card placed after the last line that started before the
 * answer was made (answers carry an absolute time; lines are relative to the session start).
 * Answers before the first line come first; answers after the last line, last.
 */
export function interleaveAnswers(
  segments: SessionDetail['segments'],
  answers: Pick<SessionDetail['answers'][number], 'createdAt'>[],
  sessionStartIso: string
): TranscriptRow[] {
  const start = Date.parse(sessionStartIso)
  const offsets = answers.map((a, index) => ({
    index,
    at: Number.isFinite(start) ? Date.parse(a.createdAt) - start : Number.POSITIVE_INFINITY
  }))
  offsets.sort((a, b) => a.at - b.at || a.index - b.index)
  const rows: TranscriptRow[] = []
  let next = 0
  for (const s of segments) {
    while (next < offsets.length && offsets[next]!.at < s.startMs) {
      rows.push({ kind: 'answer', index: offsets[next]!.index })
      next++
    }
    rows.push({ kind: 'line', speaker: s.speaker, text: s.text, startMs: s.startMs })
  }
  for (; next < offsets.length; next++) rows.push({ kind: 'answer', index: offsets[next]!.index })
  return rows
}
