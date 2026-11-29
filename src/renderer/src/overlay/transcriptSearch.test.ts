import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/transcript'
import { compactWindow, findMatches, splitMatches, stepMatch } from './transcriptSearch'

const seg = (id: string, speaker: 'them' | 'me', text: string): TranscriptSegment => ({
  id,
  speaker,
  text,
  start: 0,
  end: 0,
  isFinal: true
})

describe('splitMatches', () => {
  it('highlights every case-insensitive match', () => {
    expect(splitMatches('Budget, budget and BUDGET', 'budget')).toEqual([
      { text: 'Budget', match: true },
      { text: ', ', match: false },
      { text: 'budget', match: true },
      { text: ' and ', match: false },
      { text: 'BUDGET', match: true }
    ])
  })

  it('returns the text unchanged for an empty query or no match', () => {
    expect(splitMatches('Hello', '  ')).toEqual([{ text: 'Hello', match: false }])
    expect(splitMatches('Hello', 'xyz')).toEqual([{ text: 'Hello', match: false }])
  })
})

describe('findMatches', () => {
  const segments = [
    seg('a', 'them', 'What is the budget?'),
    seg('b', 'me', 'About 10k.'),
    seg('c', 'them', 'Budget approved.')
  ]

  it('finds segments containing the query', () => {
    expect(findMatches(segments, 'BUDGET')).toEqual(['a', 'c'])
    expect(findMatches(segments, '')).toEqual([])
  })

  it('lets you search by speaker label', () => {
    expect(findMatches(segments, 'me')).toEqual(['b'])
  })
})

describe('stepMatch', () => {
  it('wraps around in both directions', () => {
    expect(stepMatch(-1, 3, 1)).toBe(0)
    expect(stepMatch(-1, 3, -1)).toBe(2)
    expect(stepMatch(2, 3, 1)).toBe(0)
    expect(stepMatch(0, 3, -1)).toBe(2)
    expect(stepMatch(0, 0, 1)).toBe(-1)
  })
})

describe('compactWindow', () => {
  it('keeps the last 6 lines', () => {
    expect(compactWindow([1, 2, 3, 4, 5, 6, 7, 8])).toEqual([3, 4, 5, 6, 7, 8])
    expect(compactWindow([1, 2])).toEqual([1, 2])
  })
})
