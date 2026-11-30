import { describe, expect, it } from 'vitest'
import { scrollSpeed } from './teleprompterSpeed'

describe('scrollSpeed', () => {
  it('reads 150 words a minute whatever the text height', () => {
    // 300 words over 1500 px: 5 px per word; 150 wpm = 2.5 words/s = 12.5 px/s.
    expect(scrollSpeed(150, 1500, 300)).toBeCloseTo(12.5)
    // Twice the font size: twice the pixels per word, same words per second.
    expect(scrollSpeed(150, 3000, 300)).toBeCloseTo(25)
  })

  it('does not move with no text', () => {
    expect(scrollSpeed(150, 0, 0)).toBe(0)
  })
})
