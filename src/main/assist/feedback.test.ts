import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const { MAX_RATINGS, readRatings, saveRating } = await import('./feedback')

const entry = (id: string) => ({ id, question: 'Q?', answer: 'A'.repeat(1500) })

describe('answer ratings (voice profile)', () => {
  it('adds, changes and removes a rating', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'cp-fb-')), 'voice-profile.json')
    saveRating(entry('a'), 1, path)
    expect(readRatings(path)).toMatchObject([{ id: 'a', rating: 1 }])
    expect(readRatings(path)[0]!.answer).toHaveLength(1000)
    saveRating(entry('a'), -1, path)
    expect(readRatings(path)).toMatchObject([{ id: 'a', rating: -1 }])
    saveRating(entry('a'), null, path)
    expect(readRatings(path)).toEqual([])
  })

  it('keeps the newest ratings only', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'cp-fb-')), 'voice-profile.json')
    for (let i = 0; i < 8; i++) saveRating(entry(`a${i}`), 1, path, 5)
    const ratings = readRatings(path)
    expect(ratings.map((r) => r.id)).toEqual(['a3', 'a4', 'a5', 'a6', 'a7'])
    expect(MAX_RATINGS).toBe(500)
  })
})
