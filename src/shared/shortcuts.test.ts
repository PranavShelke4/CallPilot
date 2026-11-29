import { describe, expect, it, vi } from 'vitest'
import {
  acceleratorFromKeyEvent,
  DEFAULT_SHORTCUTS,
  findConflicts,
  formatAccelerator,
  parseAccelerator,
  resolveRegistrations,
  SHORTCUT_ACTIONS,
  validateBindings,
  withAlt,
  type ShortcutBindings
} from './shortcuts'

describe('parseAccelerator', () => {
  it.each([
    ['CommandOrControl+Shift+S', 'Ctrl+Shift+S'],
    ['cmdorctrl+shift+s', 'Ctrl+Shift+S'],
    ['Shift+Control+s', 'Ctrl+Shift+S'],
    ['CommandOrControl+\\', 'Ctrl+\\'],
    ['Ctrl+Return', 'Ctrl+Enter'],
    ['Ctrl+ArrowUp', 'Ctrl+Up'],
    ['Alt+F12', 'Alt+F12'],
    ['Ctrl++', 'Ctrl+Plus']
  ])('normalises %s to %s on Windows', (input, canonical) => {
    expect(parseAccelerator(input, 'win32')).toMatchObject({ ok: true, canonical })
  })

  it('maps CommandOrControl to Cmd on macOS', () => {
    expect(parseAccelerator('CommandOrControl+K', 'darwin')).toMatchObject({ canonical: 'Cmd+K' })
  })

  it.each([
    ['', /empty/],
    ['S', /need Ctrl/],
    ['Shift+S', /need Ctrl/],
    ['Ctrl+Shift', /no key/],
    ['Ctrl+A+B', /more than one key/],
    ['Ctrl+Banana', /Unsupported key/],
    ['Ctrl++S', /Malformed/]
  ])('rejects "%s"', (input, error) => {
    const parsed = parseAccelerator(input, 'win32')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error).toMatch(error)
  })
})

describe('defaults', () => {
  it('are all valid and conflict-free', () => {
    expect(validateBindings(DEFAULT_SHORTCUTS, 'win32')).toBeNull()
    expect(validateBindings(DEFAULT_SHORTCUTS, 'darwin')).toBeNull()
  })

  it('match the spec', () => {
    const shown = Object.fromEntries(
      SHORTCUT_ACTIONS.map((a) => [a, formatAccelerator(DEFAULT_SHORTCUTS[a]!, 'win32')])
    )
    expect(shown).toEqual({
      assist: 'Ctrl+Enter',
      toggleOverlay: 'Ctrl+\\',
      screenshot: 'Ctrl+Shift+S',
      toggleClickThrough: 'Ctrl+Shift+M',
      toggleListening: 'Ctrl+Shift+L',
      moveUp: 'Ctrl+Up',
      moveDown: 'Ctrl+Down',
      moveLeft: 'Ctrl+Left',
      moveRight: 'Ctrl+Right',
      prevDisplay: 'Ctrl+Alt+Left',
      nextDisplay: 'Ctrl+Alt+Right',
      opacityUp: 'Ctrl+Shift+Up',
      opacityDown: 'Ctrl+Shift+Down',
      clearAnswer: 'Ctrl+Shift+K',
      copyAnswer: 'Ctrl+Shift+C',
      panic: 'Ctrl+Shift+Q'
    })
  })
})

describe('conflicts', () => {
  it('detects two actions bound to equivalent shortcuts', () => {
    const bindings: ShortcutBindings = { ...DEFAULT_SHORTCUTS, clearAnswer: 'ctrl+shift+s' }
    expect(findConflicts(bindings, 'win32')).toEqual([
      { action: 'clearAnswer', conflictsWith: 'screenshot', accelerator: 'Ctrl+Shift+S' }
    ])
    expect(validateBindings(bindings, 'win32')).toMatch(/already used by "Screenshot and ask"/)
  })

  it('ignores disabled bindings', () => {
    const bindings: ShortcutBindings = { ...DEFAULT_SHORTCUTS, assist: null }
    expect(findConflicts(bindings, 'win32')).toEqual([])
  })
})

describe('withAlt', () => {
  it('adds Alt in canonical position', () => {
    expect(withAlt('CommandOrControl+Shift+S', 'win32')).toBe('Ctrl+Alt+Shift+S')
  })
  it('returns null when Alt is already there', () => {
    expect(withAlt('Ctrl+Alt+S', 'win32')).toBeNull()
  })
})

describe('resolveRegistrations', () => {
  const allowAll = () => true

  it('registers every default', () => {
    const tryRegister = vi.fn(allowAll)
    const status = resolveRegistrations(DEFAULT_SHORTCUTS, 'win32', tryRegister)

    expect(tryRegister).toHaveBeenCalledTimes(SHORTCUT_ACTIONS.length)
    expect(status.assist).toEqual({ state: 'registered', accelerator: 'Ctrl+Enter' })
    expect(Object.values(status).every((s) => s.state === 'registered')).toBe(true)
  })

  it('reports disabled bindings without registering them', () => {
    const tryRegister = vi.fn(allowAll)
    const status = resolveRegistrations({ ...DEFAULT_SHORTCUTS, panic: null }, 'win32', tryRegister)

    expect(status.panic).toEqual({ state: 'disabled' })
    expect(tryRegister).not.toHaveBeenCalledWith('panic', expect.anything())
  })

  it('does not register the second of two conflicting bindings', () => {
    const bindings = { ...DEFAULT_SHORTCUTS, clearAnswer: 'Ctrl+Shift+S' }
    const status = resolveRegistrations(bindings, 'win32', allowAll)

    expect(status.screenshot).toEqual({ state: 'registered', accelerator: 'Ctrl+Shift+S' })
    expect(status.clearAnswer).toEqual({ state: 'conflict', conflictsWith: 'screenshot' })
  })

  it('falls back to the default when a custom binding is taken by another app', () => {
    const bindings = { ...DEFAULT_SHORTCUTS, screenshot: 'Ctrl+Alt+P' }
    const status = resolveRegistrations(bindings, 'win32', (_a, acc) => acc !== 'Ctrl+Alt+P')

    expect(status.screenshot).toMatchObject({ state: 'fallback', accelerator: 'Ctrl+Shift+S' })
  })

  it('falls back to default+Alt when the default is taken', () => {
    const status = resolveRegistrations(
      DEFAULT_SHORTCUTS,
      'win32',
      (_a, acc) => acc !== 'Ctrl+Enter'
    )
    expect(status.assist).toMatchObject({
      state: 'fallback',
      accelerator: 'Ctrl+Alt+Enter',
      reason: expect.stringMatching(/in use/)
    })
  })

  it('treats a throwing register call as a failure', () => {
    const status = resolveRegistrations(DEFAULT_SHORTCUTS, 'win32', (action) => {
      if (action === 'panic') throw new Error('bad accelerator')
      return true
    })
    expect(status.panic).toMatchObject({ state: 'failed' })
  })

  it('never lets a fallback steal a shortcut configured for another action', () => {
    // assist's default+Alt fallback is Ctrl+Alt+Enter, which panic is configured to use.
    const bindings = { ...DEFAULT_SHORTCUTS, panic: 'Ctrl+Alt+Enter' }
    const taken = new Set(['Ctrl+Enter'])
    const status = resolveRegistrations(bindings, 'win32', (_a, acc) => !taken.has(acc))

    expect(status.assist).toMatchObject({ state: 'failed' })
    expect(status.panic).toEqual({ state: 'registered', accelerator: 'Ctrl+Alt+Enter' })
  })

  it('reports failed when nothing can be registered', () => {
    const status = resolveRegistrations(DEFAULT_SHORTCUTS, 'win32', () => false)
    expect(Object.values(status).every((s) => s.state === 'failed')).toBe(true)
  })
})

describe('acceleratorFromKeyEvent', () => {
  const key = (
    code: string,
    mods: Partial<Record<'ctrl' | 'alt' | 'shift' | 'meta', boolean>>
  ) => ({
    code,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift,
    metaKey: !!mods.meta
  })

  it('records Ctrl+Shift+S on Windows', () => {
    expect(acceleratorFromKeyEvent(key('KeyS', { ctrl: true, shift: true }), 'win32')).toBe(
      'CommandOrControl+Shift+S'
    )
  })

  it('records Cmd as CommandOrControl on macOS', () => {
    expect(acceleratorFromKeyEvent(key('Backslash', { meta: true }), 'darwin')).toBe(
      'CommandOrControl+\\'
    )
  })

  it('records arrows and function keys', () => {
    expect(acceleratorFromKeyEvent(key('ArrowUp', { ctrl: true }), 'win32')).toBe(
      'CommandOrControl+Up'
    )
    expect(acceleratorFromKeyEvent(key('F9', { alt: true }), 'win32')).toBe('Alt+F9')
  })

  it('returns null for modifier-only presses', () => {
    expect(acceleratorFromKeyEvent(key('ControlLeft', { ctrl: true }), 'win32')).toBeNull()
  })

  it('round-trips through parseAccelerator', () => {
    const recorded = acceleratorFromKeyEvent(key('Enter', { ctrl: true, alt: true }), 'win32')!
    expect(parseAccelerator(recorded, 'win32')).toMatchObject({ canonical: 'Ctrl+Alt+Enter' })
  })
})
