import { describe, expect, it } from 'vitest'
import { chipsFor, initialTurn, turnReducer, type TurnEvent } from './liveTurn'

const them = (id: string, isFinal = false, text = 'word'): TurnEvent => ({
  type: 'segment',
  segment: { id, speaker: 'them', isFinal, text }
})

describe('chipsFor', () => {
  it('groups words in threes, finals first, the partial tail marked', () => {
    expect(
      chipsFor([
        { id: 'a', text: 'How would you design', isFinal: true },
        { id: 'b', text: 'a rate limiter', isFinal: false }
      ])
    ).toEqual([
      { text: 'How would you', partial: false },
      { text: 'design', partial: false },
      { text: 'a rate limiter', partial: true }
    ])
  })

  it('ignores empty text', () => {
    expect(chipsFor([{ id: 'a', text: '  ', isFinal: false }])).toEqual([])
  })

  it('hides words that were cleared', () => {
    expect(chipsFor([{ id: 'a', text: 'one two three four', isFinal: false }], { a: 2 })).toEqual([
      { text: 'three four', partial: true }
    ])
  })
})

describe('turnReducer', () => {
  it('collects Them segments into one turn until it ends, then flashes once', () => {
    let s = turnReducer(initialTurn, them('a'))
    s = turnReducer(s, them('a', true))
    s = turnReducer(s, them('b'))
    expect(s).toMatchObject({ ids: ['a', 'b'], ended: false, flash: 0 })
    s = turnReducer(s, { type: 'end' })
    expect(s).toMatchObject({ ended: true, flash: 1 })
    expect(turnReducer(s, { type: 'end' }).flash).toBe(1) // ending twice flashes once
  })

  it('a final from Me ends the turn; new Them speech starts the next', () => {
    let s = turnReducer(initialTurn, them('a'))
    s = turnReducer(s, {
      type: 'segment',
      segment: { id: 'm', speaker: 'me', isFinal: false, text: 'x' }
    })
    expect(s.ended).toBe(false)
    s = turnReducer(s, {
      type: 'segment',
      segment: { id: 'm', speaker: 'me', isFinal: true, text: 'x' }
    })
    expect(s.ended).toBe(true)
    s = turnReducer(s, them('c'))
    expect(s).toMatchObject({ ids: ['c'], ended: false })
  })

  it('clear empties the strip without a flash; only new words come back', () => {
    let s = turnReducer(turnReducer(initialTurn, them('a', false, 'how did')), {
      type: 'clear',
      words: { a: 2 }
    })
    expect(s).toMatchObject({ ids: [], ended: true, flash: 0 })
    s = turnReducer(s, them('a', false, 'how did')) // same words: still empty
    expect(s.ids).toEqual([])
    s = turnReducer(s, them('a', false, 'how did you'))
    expect(s.ids).toEqual(['a'])
    expect(chipsFor([{ id: 'a', text: 'how did you', isFinal: false }], s.skip)).toEqual([
      { text: 'you', partial: true }
    ])
  })
})
