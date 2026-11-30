import { describe, expect, it } from 'vitest'
import { effectiveStealth, stealthLockError } from './stealth'

const locked = { stealthMode: true, stealthUnlocked: false }

describe('stealth lock', () => {
  it('keeps stealth on during a live session unless unlocked', () => {
    expect(effectiveStealth({ stealthMode: false, stealthUnlocked: false }, true)).toBe(true)
    expect(effectiveStealth({ stealthMode: false, stealthUnlocked: true }, true)).toBe(false)
    expect(effectiveStealth({ stealthMode: false, stealthUnlocked: false }, false)).toBe(false)
    expect(effectiveStealth(locked, false)).toBe(true)
  })

  it('refuses to turn stealth off while live and locked', () => {
    expect(stealthLockError({ stealthMode: false }, locked, true)).toMatch(/locked on/)
    expect(stealthLockError({ stealthMode: false }, locked, false)).toBeNull()
    expect(stealthLockError({ stealthMode: false, stealthUnlocked: true }, locked, true)).toBeNull()
    expect(
      stealthLockError({ stealthMode: false }, { ...locked, stealthUnlocked: true }, true)
    ).toBeNull()
    expect(stealthLockError({ stealthMode: true }, locked, true)).toBeNull()
  })
})
