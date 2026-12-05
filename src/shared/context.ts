/**
 * The Context tab (answer panel, toggled from ⋮): a one-screen pack for the session, made once
 * by the AI from the session plan, resume / profile, job description and documents:
 * company brief, people briefs, role map (requirement ↔ my evidence), story bank and questions
 * to ask them. Every item can be copied; clicking a story pins it to the next answer.
 */
import type { SessionMode } from './answers'

export type Strength = 'strong' | 'partial' | 'gap'

export interface ContextStory {
  id: string
  title: string
  situation: string
  action: string
  result: string
  /** Competencies it shows (leadership, conflict, impact…). */
  tags: string[]
}

export interface ContextPack {
  company: { name: string; summary: string; points: string[] }
  /** Interviewers (or contacts on a sales call): only what the session details say, plus tips. */
  people: { name: string; brief: string; tips: string[] }[]
  /** Requirement (or their need) ↔ the user's evidence. */
  roleMap: { requirement: string; evidence: string; strength: Strength }[]
  stories: ContextStory[]
  questions: string[]
}

export interface ContextState {
  status: 'empty' | 'loading' | 'ready' | 'error'
  pack: ContextPack | null
  error?: string | undefined
  generatedAt?: number | undefined
  /** The story pinned to the next answer (cleared when an answer using it finishes). */
  pinnedStoryId: string | null
  /** There's something to build a pack from (company, role, JD, resume, documents…). */
  hasInputs: boolean
}

/** A pinned story as the answer prompt gets it. */
export interface PinnedStory {
  id: string
  title: string
  text: string
}

/** A story as plain text (copy, and the pinned story in the prompt). */
export function storyText(story: ContextStory): string {
  return [
    story.title,
    `Situation: ${story.situation}`,
    `Action: ${story.action}`,
    `Result: ${story.result}`
  ].join('\n')
}

export function roleMapText(row: ContextPack['roleMap'][number]): string {
  return `${row.requirement}: ${row.evidence}`
}

export function personText(person: ContextPack['people'][number]): string {
  return [person.name, person.brief, ...person.tips.map((t) => `- ${t}`)].filter(Boolean).join('\n')
}

export function companyText(company: ContextPack['company']): string {
  return [company.name, company.summary, ...company.points.map((p) => `- ${p}`)]
    .filter(Boolean)
    .join('\n')
}

export interface ContextLabels {
  company: string
  people: string
  roleMap: string
  requirement: string
  stories: string
  questions: string
}

/** Section names by session type (a sales call has a prospect, contacts and their needs). */
export function contextLabels(mode: SessionMode): ContextLabels {
  if (mode === 'sales') {
    return {
      company: 'Prospect brief',
      people: 'Contacts',
      roleMap: 'Needs map',
      requirement: 'Their need',
      stories: 'Proof stories',
      questions: 'Questions to ask them'
    }
  }
  if (mode === 'interview') {
    return {
      company: 'Company brief',
      people: 'Interviewer brief',
      roleMap: 'Role map',
      requirement: 'Requirement',
      stories: 'Story bank',
      questions: 'Questions to ask them'
    }
  }
  return {
    company: 'Company brief',
    people: 'People',
    roleMap: 'Goals map',
    requirement: 'Goal',
    stories: 'Story bank',
    questions: 'Questions to ask them'
  }
}

export const STRENGTH_LABELS: Record<Strength, string> = {
  strong: 'Strong',
  partial: 'Partial',
  gap: 'Gap'
}
