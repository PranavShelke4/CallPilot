import { describe, expect, it } from 'vitest'
import { levelToBars } from './level'

describe('levelToBars', () => {
  it.each([
    [0, 0],
    [0.001, 0], // -60 dBFS: below the floor
    [0.01, 1], // -40 dBFS
    [0.1, 4], // -20 dBFS
    [0.5, 5] // -6 dBFS: above the ceiling
  ])('rms %f -> %i bars', (rms, bars) => {
    expect(levelToBars(rms)).toBe(bars)
  })
})
