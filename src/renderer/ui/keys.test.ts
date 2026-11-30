import { describe, expect, it } from 'vitest'
import { keyCapLabels } from './keys'

describe('keyCapLabels', () => {
  it('uses symbols for Shift and Enter on Windows', () => {
    expect(keyCapLabels('CommandOrControl+Shift+Enter')).toEqual(['Ctrl', '⇧', '↵'])
  })
  it('uses Mac symbols on macOS', () => {
    expect(keyCapLabels('CmdOrCtrl+Alt+Up', 'darwin')).toEqual(['⌘', '⌥', '↑'])
  })
  it('handles the plus key and single letters', () => {
    expect(keyCapLabels('Ctrl++')).toEqual(['Ctrl', '+'])
    expect(keyCapLabels('alt+s')).toEqual(['Alt', 'S'])
  })
  it('accepts space-separated text as-is', () => {
    expect(keyCapLabels('Ctrl ⇧ ↵')).toEqual(['Ctrl', '⇧', '↵'])
  })
  it('returns nothing for an empty shortcut', () => {
    expect(keyCapLabels('  ')).toEqual([])
  })
})
