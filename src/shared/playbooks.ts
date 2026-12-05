/**
 * Playbooks: saved sets of {name, mode, instructions, quick actions, answer style}. Using one
 * sets the session type, the answer style and the quick-action bar; its instructions go into
 * every answer's prompt (after the session's own). Six presets ship; users create, duplicate,
 * edit, delete, and export / import them as JSON.
 */
import { z } from 'zod'
import { BUILTIN_ACTIONS, CUSTOM_ACTION_ID, type QuickAction } from './actions'
import {
  ANSWER_FORMATS,
  ANSWER_LENGTHS,
  ANSWER_TONES,
  SESSION_MODES,
  type AnswerFormat,
  type AnswerLength,
  type AnswerTone,
  type SessionMode
} from './answers'

export interface Playbook {
  /** "preset-…" for the built-in ones, else a UUID. */
  id: string
  name: string
  mode: SessionMode
  /** Added to every answer's instructions while the playbook is in use. */
  instructions: string
  /** Quick actions shown in the bar, by id (built-in or custom). */
  quickActions: string[]
  answerStyle: { format: AnswerFormat; length: AnswerLength; tone: AnswerTone }
}

export const MAX_PLAYBOOKS = 50
export const MAX_PLAYBOOK_NAME = 60
export const MAX_PLAYBOOK_INSTRUCTIONS = 4000
/** The export file's marker and version. */
export const PLAYBOOK_FILE_KIND = 'callpilot-playbook'
export const PLAYBOOK_FILE_VERSION = 1

export const PRESET_PLAYBOOKS: readonly Playbook[] = [
  {
    id: 'preset-software-interview',
    name: 'Software interview',
    mode: 'interview',
    instructions:
      'I am interviewing for a software engineering role. Favour concrete technical detail: name the technologies, trade-offs and numbers from my real projects. For behavioral questions use STAR with a measurable result. For coding and system design, think out loud and state assumptions.',
    quickActions: ['say', 'clarify', 'bridge', 'followups', 'ask'],
    answerStyle: { format: 'script-bullets', length: 'medium', tone: 'confident' }
  },
  {
    id: 'preset-pm-interview',
    name: 'Product / PM interview',
    mode: 'interview',
    instructions:
      'I am interviewing for a product manager role. Structure answers with a clear framework (user, problem, options, trade-offs, metrics), start from the user and the business goal, name success metrics, and use examples of products I shipped and decisions I made with data.',
    quickActions: ['say', 'clarify', 'bridge', 'followups', 'ask'],
    answerStyle: { format: 'script-bullets', length: 'medium', tone: 'confident' }
  },
  {
    id: 'preset-hr-round',
    name: 'HR round',
    mode: 'interview',
    instructions:
      'This is an HR / culture round. Be warm, honest and positive; keep answers short. On salary, notice period or relocation give a clear range or answer without over-explaining, and never criticise a past employer. Show motivation for this company and role.',
    quickActions: ['say', 'bridge', 'followups', 'ask'],
    answerStyle: { format: 'full-script', length: 'short', tone: 'friendly' }
  },
  {
    id: 'preset-sales-discovery',
    name: 'Sales discovery call',
    mode: 'sales',
    instructions:
      'This is a discovery call. Listen more than pitch: ask open questions about their goals, current process, pains, budget, timeline and decision makers. Tie anything I say about the product to a pain they named. Never promise anything outside the deal context.',
    quickActions: ['say', 'followups', 'objection', 'needs', 'ask'],
    answerStyle: { format: 'bullets', length: 'short', tone: 'friendly' }
  },
  {
    id: 'preset-client-status',
    name: 'Client status meeting',
    mode: 'client-meeting',
    instructions:
      'This is a status meeting with a client. Be clear and accountable: progress against what was agreed, risks with a mitigation, and what I need from them. Don’t commit to new dates or scope without saying it will be confirmed.',
    quickActions: ['say', 'recap', 'clarify', 'factcheck', 'ask'],
    answerStyle: { format: 'bullets', length: 'short', tone: 'professional' }
  },
  {
    id: 'preset-customer-support',
    name: 'Customer support',
    mode: 'general',
    instructions:
      'I am helping a customer with a problem. Acknowledge the issue first, ask for the details needed to diagnose it, give step-by-step fixes from the documents, and say clearly when something needs escalation. Stay calm and never blame the customer.',
    quickActions: ['say', 'clarify', 'recap', 'factcheck', 'ask'],
    answerStyle: { format: 'full-script', length: 'short', tone: 'friendly' }
  }
]

export function isPreset(id: string): boolean {
  return id.startsWith('preset-')
}

/** The presets, then the user's playbooks. */
export function allPlaybooks(saved: readonly Playbook[]): Playbook[] {
  return [...PRESET_PLAYBOOKS, ...saved]
}

export function findPlaybook(saved: readonly Playbook[], id: string | null): Playbook | null {
  if (!id) return null
  return allPlaybooks(saved).find((p) => p.id === id) ?? null
}

/** "Name", "Name (copy)", "Name (copy 2)"…: a name no playbook has yet. */
export function uniqueName(name: string, existing: readonly Playbook[]): string {
  const taken = new Set(existing.map((p) => p.name.toLowerCase()))
  const base = name.trim().slice(0, MAX_PLAYBOOK_NAME - 9) || 'Playbook'
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${base} (copy)` : `${base} (copy ${n})`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

/** A copy to edit (the presets can't be edited, only duplicated). */
export function duplicatePlaybook(
  source: Playbook,
  existing: readonly Playbook[],
  newId: string
): Playbook {
  return {
    ...source,
    id: newId,
    name: uniqueName(source.name, existing),
    quickActions: [...source.quickActions],
    answerStyle: { ...source.answerStyle }
  }
}

/**
 * What using a playbook changes in settings: the session type, the answer style, which quick
 * actions are in the bar (ids it names that don't exist here are skipped), and the active
 * playbook (its instructions go in the prompt).
 */
export function applyPlaybook(
  playbook: Playbook,
  quickActions: readonly QuickAction[]
): {
  activePlaybookId: string
  sessionMode: SessionMode
  answerFormat: AnswerFormat
  answerLength: AnswerLength
  answerTone: AnswerTone
  quickActions: QuickAction[]
} {
  const wanted = new Set(playbook.quickActions)
  return {
    activePlaybookId: playbook.id,
    sessionMode: playbook.mode,
    answerFormat: playbook.answerStyle.format,
    answerLength: playbook.answerStyle.length,
    answerTone: playbook.answerStyle.tone,
    quickActions: quickActions.map((a) => ({ ...a, enabled: wanted.has(a.id) }))
  }
}

const actionId = z
  .string()
  .refine(
    (id) => (BUILTIN_ACTIONS as readonly string[]).includes(id) || CUSTOM_ACTION_ID.test(id),
    'Unknown quick action'
  )

/** A playbook's fields (without its id): what is saved, exported and imported. */
export const playbookFieldsSchema = z.strictObject({
  name: z.string().trim().min(1, 'Give the playbook a name').max(MAX_PLAYBOOK_NAME),
  mode: z.enum(SESSION_MODES),
  instructions: z.string().max(MAX_PLAYBOOK_INSTRUCTIONS),
  quickActions: z.array(actionId).max(BUILTIN_ACTIONS.length + 15),
  answerStyle: z.strictObject({
    format: z.enum(ANSWER_FORMATS),
    length: z.enum(ANSWER_LENGTHS),
    tone: z.enum(ANSWER_TONES)
  })
})

export const playbookSchema = playbookFieldsSchema.extend({
  id: z.string().regex(/^(preset-[a-z0-9-]+|[0-9a-f-]{36})$/)
})

/** The export file: one playbook, without its id. */
export function playbookToJson(playbook: Playbook): string {
  const fields = {
    name: playbook.name,
    mode: playbook.mode,
    instructions: playbook.instructions,
    quickActions: playbook.quickActions,
    answerStyle: playbook.answerStyle
  }
  return `${JSON.stringify(
    { kind: PLAYBOOK_FILE_KIND, version: PLAYBOOK_FILE_VERSION, playbook: fields },
    null,
    2
  )}\n`
}

/**
 * Reads an export file (or a bare playbook object). Throws a readable error for anything
 * that isn't a valid playbook.
 */
export function playbookFromJson(text: string): Omit<Playbook, 'id'> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('That file isn’t JSON.')
  }
  const wrapped =
    parsed && typeof parsed === 'object' && 'playbook' in parsed
      ? (parsed as { kind?: unknown; version?: unknown; playbook: unknown })
      : null
  if (wrapped && wrapped.kind !== undefined && wrapped.kind !== PLAYBOOK_FILE_KIND) {
    throw new Error('That file isn’t a CallPilot playbook.')
  }
  if (wrapped && typeof wrapped.version === 'number' && wrapped.version > PLAYBOOK_FILE_VERSION) {
    throw new Error('That playbook was made by a newer CallPilot. Update the app to import it.')
  }
  const result = playbookFieldsSchema.safeParse(wrapped ? wrapped.playbook : parsed)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new Error(
      `Not a valid playbook${issue ? ` (${issue.path.join('.') || 'file'}: ${issue.message})` : ''}.`
    )
  }
  return result.data
}
