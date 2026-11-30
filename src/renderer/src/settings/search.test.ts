import { describe, expect, it } from 'vitest'
import { matches, searchWords } from './search'

describe('settings search', () => {
  it('splits a query into lower-case words', () => {
    expect(searchWords('  Dark   MODE ')).toEqual(['dark', 'mode'])
    expect(searchWords('')).toEqual([])
  })
  it('matches when every word appears, in any order', () => {
    expect(matches('Theme Dark, light, or follow Windows.', ['light', 'theme'])).toBe(true)
    expect(matches('Theme Dark, light, or follow Windows.', ['light', 'opacity'])).toBe(false)
  })
})
