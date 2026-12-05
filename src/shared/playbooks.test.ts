import { describe, expect, it } from 'vitest'
import {
  BUILTIN_ACTION_INFO,
  BUILTIN_ACTIONS,
  DEFAULT_QUICK_ACTIONS,
  normalizeQuickActions
} from './actions'
import {
  allPlaybooks,
  applyPlaybook,
  duplicatePlaybook,
  findPlaybook,
  playbookFieldsSchema,
  playbookFromJson,
  playbookToJson,
  PRESET_PLAYBOOKS,
  uniqueName,
  type Playbook
} from './playbooks'

describe('quick actions', () => {
  it('has the eight built-ins plus Ask, sales ones marked, compact bar by default', () => {
    expect(BUILTIN_ACTIONS.map((id) => BUILTIN_ACTION_INFO[id].name)).toEqual([
      'What should I say?',
      'Follow-up questions to ask',
      'Recap so far',
      'Clarifying question',
      'Fact check last claim',
      'Bridge to my strengths',
      'Handle this objection',
      'Summarise their needs',
      'Ask…'
    ])
    expect(BUILTIN_ACTION_INFO.objection.modes).toEqual(['sales'])
    expect(BUILTIN_ACTION_INFO.needs.modes).toEqual(['sales'])
    expect(DEFAULT_QUICK_ACTIONS.filter((a) => a.enabled).map((a) => a.id)).toEqual([
      'say',
      'followups',
      'recap',
      'factcheck',
      'ask'
    ])
  })

  it('adds new built-ins to settings saved by an older version (keeping the user’s choices)', () => {
    const old = [
      { ...DEFAULT_QUICK_ACTIONS[0]!, enabled: false, shortcut: 'Alt+1' },
      {
        id: 'custom-x',
        builtin: null,
        name: 'X',
        prompt: 'Do x',
        style: 'speak' as const,
        shortcut: null,
        enabled: true
      }
    ]
    const list = normalizeQuickActions(old)
    expect(list.map((a) => a.id)).toEqual([...BUILTIN_ACTIONS, 'custom-x'])
    expect(list[0]).toMatchObject({ enabled: false, shortcut: 'Alt+1' })
  })
})

function fieldsOf(p: Playbook): Omit<Playbook, 'id'> {
  const { name, mode, instructions, quickActions, answerStyle } = p
  return { name, mode, instructions, quickActions, answerStyle }
}

describe('playbooks', () => {
  it('ships the six presets, all valid', () => {
    expect(PRESET_PLAYBOOKS.map((p) => p.name)).toEqual([
      'Software interview',
      'Product / PM interview',
      'HR round',
      'Sales discovery call',
      'Client status meeting',
      'Customer support'
    ])
    for (const p of PRESET_PLAYBOOKS) {
      const fields = fieldsOf(p)
      expect(playbookFieldsSchema.safeParse(fields).success, p.name).toBe(true)
      for (const action of p.quickActions)
        expect(BUILTIN_ACTIONS as readonly string[]).toContain(action)
    }
    expect(PRESET_PLAYBOOKS.find((p) => p.mode === 'sales')!.quickActions).toEqual(
      expect.arrayContaining(['objection', 'needs'])
    )
  })

  it('using one sets the mode, answer style and the bar (unknown actions skipped)', () => {
    const playbook: Playbook = {
      ...PRESET_PLAYBOOKS[3]!,
      quickActions: ['say', 'objection', 'custom-gone']
    }
    const patch = applyPlaybook(playbook, normalizeQuickActions([]))
    expect(patch).toMatchObject({
      activePlaybookId: 'preset-sales-discovery',
      sessionMode: 'sales',
      answerFormat: 'bullets',
      answerLength: 'short',
      answerTone: 'friendly'
    })
    expect(patch.quickActions.filter((a) => a.enabled).map((a) => a.id)).toEqual([
      'say',
      'objection'
    ])
  })

  it('duplicates with a fresh id and a free name', () => {
    const copy = duplicatePlaybook(PRESET_PLAYBOOKS[0]!, PRESET_PLAYBOOKS, 'id-1')
    expect(copy).toMatchObject({ id: 'id-1', name: 'Software interview (copy)' })
    expect(uniqueName('Software interview', [...PRESET_PLAYBOOKS, copy])).toBe(
      'Software interview (copy 2)'
    )
    expect(uniqueName('Brand new', PRESET_PLAYBOOKS)).toBe('Brand new')
    expect(findPlaybook([copy], 'id-1')).toBe(copy)
    expect(findPlaybook([], 'preset-hr-round')!.name).toBe('HR round')
    expect(findPlaybook([], null)).toBeNull()
    expect(allPlaybooks([copy])).toHaveLength(7)
  })

  it('round-trips through JSON (without the id), and rejects bad files', () => {
    const p = PRESET_PLAYBOOKS[1]!
    const json = playbookToJson(p)
    expect(JSON.parse(json)).toMatchObject({ kind: 'callpilot-playbook', version: 1 })
    expect(json).not.toContain(p.id)
    const fields = fieldsOf(p)
    expect(playbookFromJson(json)).toEqual(fields)
    // A bare playbook object is fine too.
    expect(playbookFromJson(JSON.stringify(fields))).toEqual(fields)

    expect(() => playbookFromJson('not json')).toThrow('isn’t JSON')
    expect(() => playbookFromJson(JSON.stringify({ kind: 'other', playbook: fields }))).toThrow(
      'isn’t a CallPilot playbook'
    )
    expect(() =>
      playbookFromJson(
        JSON.stringify({ kind: 'callpilot-playbook', version: 99, playbook: fields })
      )
    ).toThrow('newer CallPilot')
    expect(() => playbookFromJson(JSON.stringify({ ...fields, mode: 'party' }))).toThrow(
      /Not a valid playbook \(mode:/
    )
    expect(() => playbookFromJson(JSON.stringify({ ...fields, extra: 1 }))).toThrow(
      'Not a valid playbook'
    )
  })
})
