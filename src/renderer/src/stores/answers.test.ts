import { describe, expect, it } from 'vitest'
import type { AnswerEntry } from '@shared/assist'
import { applyAssistEvent, currentIndex } from './answers'

const entry = (id: string): AnswerEntry => ({
  id,
  question: null,
  text: '',
  state: 'thinking',
  length: 'medium',
  source: 'assist',
  createdAt: 0
})

describe('applyAssistEvent', () => {
  const empty = { entries: [], viewIndex: null, startedCount: 0 }

  it('appends started answers and brings them into view', () => {
    let s = applyAssistEvent(empty, { type: 'started', entry: entry('a') })
    s = { ...s, viewIndex: 0 } // user browsing an older answer
    s = applyAssistEvent(s, { type: 'started', entry: entry('b') })
    expect(s.entries.map((e) => e.id)).toEqual(['a', 'b'])
    expect(s.viewIndex).toBeNull()
    expect(currentIndex(s)).toBe(1)
    expect(s.startedCount).toBe(2)
  })

  it('appends streamed text and updates state', () => {
    let s = applyAssistEvent(empty, { type: 'started', entry: entry('a') })
    s = applyAssistEvent(s, { type: 'delta', id: 'a', text: 'Hel' })
    s = applyAssistEvent(s, { type: 'delta', id: 'a', text: 'lo' })
    s = applyAssistEvent(s, { type: 'state', id: 'a', state: 'error', error: 'Boom' })
    expect(s.entries[0]).toMatchObject({ text: 'Hello', state: 'error', error: 'Boom' })
  })

  it('reset empties the history', () => {
    const s = applyAssistEvent(applyAssistEvent(empty, { type: 'started', entry: entry('a') }), {
      type: 'reset'
    })
    expect(s.entries).toEqual([])
  })
})
