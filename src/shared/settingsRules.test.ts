import { describe, expect, it } from 'vitest'
import { phraseRules } from './answers'
import { turnSilenceMs } from './transcript'

describe('turnSilenceMs', () => {
  it('maps sensitivity 0..1 to 1,400..400 ms of silence', () => {
    expect(turnSilenceMs(0)).toBe(1400)
    expect(turnSilenceMs(0.5)).toBe(900)
    expect(turnSilenceMs(1)).toBe(400)
  })
  it('clamps out-of-range values', () => {
    expect(turnSilenceMs(-1)).toBe(1400)
    expect(turnSilenceMs(3)).toBe(400)
  })
})

describe('phraseRules', () => {
  it('is empty without phrases', () => {
    expect(phraseRules([], [])).toBe('')
  })
  it('lists preferred and banned phrases as instructions', () => {
    const rules = phraseRules(['in my experience'], ['synergy', 'leverage'])
    expect(rules).toContain('"in my experience"')
    expect(rules).toMatch(/Never use these words or phrases: "synergy", "leverage"/)
    expect(rules.split('\n')).toHaveLength(2)
  })
})
