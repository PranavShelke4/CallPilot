import { describe, expect, it } from 'vitest'
import { chipsFor, confirmedWords, initialTurn, turnReducer, type TurnEvent } from './liveTurn'

const them = (id: string, isFinal = false, text = 'word'): TurnEvent => ({
  type: 'segment',
  segment: { id, speaker: 'them', isFinal, text }
})
const me = (id: string, isFinal = false): TurnEvent => ({
  type: 'segment',
  segment: { id, speaker: 'me', isFinal, text: 'mm-hmm' }
})

describe('chipsFor', () => {
  it('confirmed words solid, the interim tail partial, in threes', () => {
    expect(
      chipsFor([
        { id: 'a', text: 'How would you design a rate limiter', isFinal: false, finalWords: 4 }
      ])
    ).toEqual([
      { text: 'How would you', partial: false },
      { text: 'design', partial: false },
      { text: 'a rate limiter', partial: true }
    ])
  })

  it('all solid once the turn has ended', () => {
    expect(
      chipsFor([{ id: 'a', text: 'How would you scale it?', isFinal: true, finalWords: 2 }])
    ).toEqual([
      { text: 'How would you', partial: false },
      { text: 'scale it?', partial: false }
    ])
  })

  it('all partial while nothing is confirmed yet (Flux sends interim text until the end)', () => {
    expect(chipsFor([{ id: 'a', text: 'tell me about', isFinal: false }])).toEqual([
      { text: 'tell me about', partial: true }
    ])
    expect(confirmedWords({ text: 'a b', isFinal: false, finalWords: 9 })).toBe(2)
  })

  it('ignores empty text and hides words that were cleared', () => {
    expect(chipsFor([{ id: 'a', text: '  ', isFinal: false }])).toEqual([])
    expect(
      chipsFor([{ id: 'a', text: 'one two three four', isFinal: false, finalWords: 3 }], { a: 2 })
    ).toEqual([
      { text: 'three', partial: false },
      { text: 'four', partial: true }
    ])
  })
})

describe('turnReducer (follows the turn events)', () => {
  it('shows the current Them turn live and flashes once on its end of turn', () => {
    let s = turnReducer(initialTurn, them('t1', false, 'how'))
    s = turnReducer(s, them('t1', false, 'how would you'))
    expect(s).toMatchObject({ ids: ['t1'], ended: false, flash: 0 })
    s = turnReducer(s, them('t1', true, 'How would you scale it?')) // endOfTurn
    expect(s).toMatchObject({ ids: ['t1'], ended: true, flash: 1 })
    expect(turnReducer(s, them('t1', true, 'How would you scale it?')).flash).toBe(1)
  })

  it('keeps the ended turn on screen until Them speaks again; the next turn replaces it', () => {
    let s = turnReducer(initialTurn, them('t1', true, 'First question?'))
    expect(s).toMatchObject({ ids: ['t1'], ended: true, flash: 1 })
    s = turnReducer(s, them('t3', false, 'and'))
    expect(s).toMatchObject({ ids: ['t3'], ended: false, flash: 1 })
  })

  it('Me speaking does not end or replace Them’s turn', () => {
    let s = turnReducer(initialTurn, them('t1', false, 'so tell me'))
    s = turnReducer(s, me('t2'))
    s = turnReducer(s, me('t2', true))
    expect(s).toMatchObject({ ids: ['t1'], ended: false, flash: 0 })
  })

  it('load shows Them’s latest turn without a flash', () => {
    const s = turnReducer(initialTurn, {
      type: 'load',
      segments: [
        { id: 't1', speaker: 'them', isFinal: true, text: 'Old question?' },
        { id: 't2', speaker: 'me', isFinal: true, text: 'Answer.' },
        { id: 't3', speaker: 'them', isFinal: false, text: 'And now' }
      ]
    })
    expect(s).toMatchObject({ ids: ['t3'], ended: false, flash: 0 })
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
