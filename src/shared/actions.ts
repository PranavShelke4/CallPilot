/**
 * Quick actions: one-click actions under the answer panel and in the overlay's ⋮ › Actions
 * menu. Nine are built in (their prompts are templates in src/main/llm/promptBuilder.ts);
 * users can add their own with a name, a prompt and an optional global shortcut. Stored in
 * settings as `quickActions`; `enabled` puts one in the bar (the menu lists them all).
 */
import type { SessionMode } from './answers'
import {
  parseAccelerator,
  SHORTCUT_LABELS,
  type ShortcutBindings,
  type ShortcutPlatform
} from './shortcuts'

export const BUILTIN_ACTIONS = [
  'say',
  'followups',
  'recap',
  'clarify',
  'factcheck',
  'bridge',
  'objection',
  'needs',
  'ask'
] as const
export type BuiltinActionId = (typeof BUILTIN_ACTIONS)[number]

/** speak: words for the user to say (first person) · notes: for the user to read. */
export type ActionStyle = 'speak' | 'notes'

export interface QuickAction {
  /** Built-in id, or "custom-…" for user actions. */
  id: string
  builtin: BuiltinActionId | null
  name: string
  /** The instruction for custom actions; '' for built-ins (their template is used). */
  prompt: string
  style: ActionStyle
  /** Global shortcut (accelerator), or null for none. */
  shortcut: string | null
  /** Shown in the quick-action bar. */
  enabled: boolean
}

export const BUILTIN_ACTION_INFO: Record<
  BuiltinActionId,
  {
    name: string
    style: ActionStyle
    hint: string
    /** In the bar by default (the ⋮ › Actions menu lists every action). */
    inBar: boolean
    /** Made for these session types (shown as a hint; they still run anywhere). */
    modes?: readonly SessionMode[]
  }
> = {
  say: {
    name: 'What should I say?',
    style: 'speak',
    hint: 'Best next response, from the last 2 minutes',
    inBar: true
  },
  followups: {
    name: 'Follow-up questions to ask',
    style: 'speak',
    hint: '3 smart questions you could ask next',
    inBar: true
  },
  recap: {
    name: 'Recap so far',
    style: 'notes',
    hint: '5-bullet summary of the conversation so far',
    inBar: true
  },
  clarify: {
    name: 'Clarifying question',
    style: 'speak',
    hint: 'One question to pin down what they’re really asking',
    inBar: false
  },
  factcheck: {
    name: 'Fact check last claim',
    style: 'notes',
    hint: 'Checks the last claim from Them, flags uncertainty',
    inBar: true
  },
  bridge: {
    name: 'Bridge to my strengths',
    style: 'speak',
    hint: 'Steer from the current topic to something you’re strong at',
    inBar: false
  },
  objection: {
    name: 'Handle this objection',
    style: 'speak',
    hint: 'Acknowledge, reframe and answer their latest objection',
    inBar: false,
    modes: ['sales']
  },
  needs: {
    name: 'Summarise their needs',
    style: 'notes',
    hint: 'Their needs, pains, constraints and next steps so far',
    inBar: false,
    modes: ['sales']
  },
  ask: {
    name: 'Ask…',
    style: 'speak',
    hint: 'Type a question about the conversation',
    inBar: true
  }
}

/** Ids of user actions: "custom-" and a short slug. */
export const CUSTOM_ACTION_ID = /^custom-[a-z0-9-]{1,40}$/

export const MAX_CUSTOM_ACTIONS = 15
export const MAX_ACTION_NAME = 40
export const MAX_ACTION_PROMPT = 4000

export const DEFAULT_QUICK_ACTIONS: QuickAction[] = BUILTIN_ACTIONS.map((id) => ({
  id,
  builtin: id,
  name: BUILTIN_ACTION_INFO[id].name,
  prompt: '',
  style: BUILTIN_ACTION_INFO[id].style,
  shortcut: null,
  enabled: BUILTIN_ACTION_INFO[id].inBar
}))

/**
 * Settings saved by an older version may lack a built-in: the built-ins always come first,
 * in their fixed order (keeping the user's shortcut / enabled choices), then custom actions.
 * Built-in names, styles and prompts always come from the code.
 */
export function normalizeQuickActions(saved: readonly QuickAction[] | undefined): QuickAction[] {
  const list = saved ?? []
  const builtins = DEFAULT_QUICK_ACTIONS.map((def) => {
    const mine = list.find((a) => a.builtin === def.builtin)
    return mine ? { ...def, shortcut: mine.shortcut, enabled: mine.enabled } : def
  })
  const custom = list.filter((a) => a.builtin === null).slice(0, MAX_CUSTOM_ACTIONS)
  return [...builtins, ...custom]
}

/**
 * Checks a list before it's saved. Returns an error message, or null if it's fine:
 * names and prompts present, shortcuts valid and not used by another action or by one
 * of the fixed shortcuts (Settings > Keyboard shortcuts).
 */
export function validateQuickActions(
  actions: readonly QuickAction[],
  fixed: ShortcutBindings,
  platform: ShortcutPlatform
): string | null {
  const ids = new Set<string>()
  for (const action of actions) {
    if (ids.has(action.id)) return `Two actions share the id "${action.id}"`
    ids.add(action.id)
    if (action.builtin === null) {
      if (!action.name.trim()) return 'Give the action a name'
      if (!action.prompt.trim()) return `"${action.name}" needs a prompt`
    }
  }

  const fixedOwners = new Map<string, string>()
  for (const [key, accelerator] of Object.entries(fixed)) {
    if (!accelerator) continue
    const parsed = parseAccelerator(accelerator, platform)
    if (parsed.ok) fixedOwners.set(parsed.canonical, SHORTCUT_LABELS[key as keyof ShortcutBindings])
  }
  const actionOwners = new Map<string, string>()
  for (const action of actions) {
    if (!action.shortcut) continue
    const parsed = parseAccelerator(action.shortcut, platform)
    if (!parsed.ok) return `${action.name}: ${parsed.error}`
    const fixedOwner = fixedOwners.get(parsed.canonical)
    if (fixedOwner) return `${parsed.canonical} is already used by "${fixedOwner}"`
    const other = actionOwners.get(parsed.canonical)
    if (other) return `${parsed.canonical} is already used by "${other}"`
    actionOwners.set(parsed.canonical, action.name)
  }
  return null
}
