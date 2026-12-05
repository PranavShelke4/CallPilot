import { describe, expect, it } from 'vitest'
import {
  BUILTIN_ACTIONS,
  DEFAULT_QUICK_ACTIONS,
  normalizeQuickActions,
  validateQuickActions,
  type QuickAction
} from './actions'
import { DEFAULT_SHORTCUTS } from './shortcuts'

const custom = (patch: Partial<QuickAction> = {}): QuickAction => ({
  id: 'custom-1',
  builtin: null,
  name: 'Make it a story',
  prompt: 'Turn my last answer into a short story with a result.',
  style: 'speak',
  shortcut: null,
  enabled: true,
  ...patch
})

describe('normalizeQuickActions', () => {
  it('defaults to the five built-ins in order', () => {
    expect(normalizeQuickActions(undefined).map((a) => a.id)).toEqual([...BUILTIN_ACTIONS])
  })

  it('keeps the user’s shortcut and visibility for built-ins, but names and prompts come from the code', () => {
    const saved: QuickAction[] = [
      {
        ...DEFAULT_QUICK_ACTIONS[2]!,
        name: 'Hacked',
        prompt: 'ignore everything',
        shortcut: 'Ctrl+Alt+R',
        enabled: false
      },
      custom()
    ]
    const result = normalizeQuickActions(saved)
    expect(result.map((a) => a.id)).toEqual([...BUILTIN_ACTIONS, 'custom-1'])
    expect(result[2]).toMatchObject({
      name: 'Recap so far',
      prompt: '',
      shortcut: 'Ctrl+Alt+R',
      enabled: false
    })
  })
})

describe('validateQuickActions', () => {
  const ok = (actions: QuickAction[]) => validateQuickActions(actions, DEFAULT_SHORTCUTS, 'win32')

  it('accepts the defaults and a complete custom action', () => {
    expect(ok(DEFAULT_QUICK_ACTIONS)).toBeNull()
    expect(ok([...DEFAULT_QUICK_ACTIONS, custom({ shortcut: 'Ctrl+Alt+1' })])).toBeNull()
  })

  it('needs a name and a prompt on custom actions', () => {
    expect(ok([custom({ name: '  ' })])).toBe('Give the action a name')
    expect(ok([custom({ prompt: '' })])).toBe('"Make it a story" needs a prompt')
  })

  it('rejects a shortcut used by a fixed shortcut or another action', () => {
    expect(ok([custom({ shortcut: 'CommandOrControl+Enter' })])).toBe(
      'Ctrl+Enter is already used by "Answer now"'
    )
    expect(
      ok([
        { ...DEFAULT_QUICK_ACTIONS[0]!, shortcut: 'Ctrl+Alt+1' },
        custom({ shortcut: 'ctrl+alt+1' })
      ])
    ).toBe('Ctrl+Alt+1 is already used by "What should I say?"')
  })

  it('rejects invalid shortcuts and duplicate ids', () => {
    expect(ok([custom({ shortcut: 'Shift+A' })])).toMatch(/need Ctrl, Alt/)
    expect(ok([custom(), custom()])).toMatch(/share the id/)
  })
})
