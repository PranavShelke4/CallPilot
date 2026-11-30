import { describe, expect, it } from 'vitest'
import { ANSWER_HISTORY_LIMIT, type AnswerEntry } from '@shared/assist'
import { applyAssistEvent, currentIndex, pendingQuestion } from './answers'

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

describe('pendingQuestion (the "Answer this" chip)', () => {
  const answer = (createdAt: number): AnswerEntry => ({ ...entry(`a${createdAt}`), createdAt })
  const detected = (detectedAt: number) => ({
    question: 'Why did you leave?',
    source: 'heuristic' as const,
    detectedAt
  })

  it('shows a detected question until an answer newer than it starts', () => {
    expect(pendingQuestion({ entries: [], detected: detected(100) })).toMatchObject({
      question: 'Why did you leave?'
    })
    // Auto Answer answered it: the answer starts right after detection.
    expect(pendingQuestion({ entries: [answer(100)], detected: detected(100) })).toBeNull()
  })

  it('keeps the chip for a question skipped by the rate limit', () => {
    // Auto answer at t=7.8 s; the next question at t=9.8 s was rate-limited.
    expect(pendingQuestion({ entries: [answer(7800)], detected: detected(9800) })).not.toBeNull()
  })

  it('shows nothing without a detected question', () => {
    expect(pendingQuestion({ entries: [answer(1)], detected: null })).toBeNull()
  })
})

describe('answer history limit', () => {
  it('keeps the same number of answers as the main process', () => {
    let s = { entries: [] as AnswerEntry[], viewIndex: null as number | null, startedCount: 0 }
    for (let i = 0; i < ANSWER_HISTORY_LIMIT + 5; i++) {
      s = applyAssistEvent(s, { type: 'started', entry: entry(`a${i}`) })
    }
    expect(s.entries).toHaveLength(ANSWER_HISTORY_LIMIT)
    expect(s.entries[0]?.id).toBe('a5')
    expect(s.startedCount).toBe(ANSWER_HISTORY_LIMIT + 5)
  })
})
