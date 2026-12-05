import { describe, expect, it } from 'vitest'
import {
  actionItemText,
  answerScore,
  canSyncHubSpot,
  emailLabel,
  emailText,
  interleaveAnswers
} from './report'

describe('interleaveAnswers', () => {
  const start = '2026-12-01T10:00:00.000Z'
  const segments = [
    { speaker: 'them' as const, text: 'Tell me about yourself.', startMs: 1_000 },
    { speaker: 'me' as const, text: 'Sure…', startMs: 6_000 },
    { speaker: 'them' as const, text: 'Why us?', startMs: 30_000 }
  ]

  it('puts each answer after the last line that started before it', () => {
    const rows = interleaveAnswers(
      segments,
      [
        { createdAt: '2026-12-01T10:00:35.000Z' }, // after "Why us?"
        { createdAt: '2026-12-01T10:00:03.000Z' } // after the first question
      ],
      start
    )
    expect(rows.map((r) => (r.kind === 'line' ? r.text : `#${r.index}`))).toEqual([
      'Tell me about yourself.',
      '#1',
      'Sure…',
      'Why us?',
      '#0'
    ])
  })

  it('answers before the first line come first; no transcript lists the answers', () => {
    const early = interleaveAnswers(segments, [{ createdAt: '2026-12-01T09:59:00.000Z' }], start)
    expect(early[0]).toEqual({ kind: 'answer', index: 0 })
    expect(interleaveAnswers([], [{ createdAt: start }, { createdAt: start }], start)).toEqual([
      { kind: 'answer', index: 0 },
      { kind: 'answer', index: 1 }
    ])
  })

  it('a bad session time puts the answers last', () => {
    const rows = interleaveAnswers(segments, [{ createdAt: start }], 'not a date')
    expect(rows.at(-1)).toEqual({ kind: 'answer', index: 0 })
  })
})

describe('report helpers', () => {
  it('scores, action items, email', () => {
    expect(answerScore({ relevance: 5, structure: 3, specificity: 4, conciseness: 3 })).toBe(3.8)
    expect(
      actionItemText({ task: 'Send proposal', owner: 'Me', due: '2026-12-04', dueText: '' })
    ).toBe('Send proposal — Me — 2026-12-04')
    expect(actionItemText({ task: 'Intro to CFO', owner: '', due: '', dueText: 'next week' })).toBe(
      'Intro to CFO — next week'
    )
    expect(emailText({ subject: 'Thanks', body: 'Hi' })).toBe('Subject: Thanks\n\nHi')
    expect(emailText({ subject: '', body: 'Hi' })).toBe('Hi')
    expect(emailLabel('interview')).toBe('Thank-you email')
    expect(emailLabel('sales')).toBe('Recap email')
    expect(emailLabel('general')).toBe('Follow-up email')
    expect(canSyncHubSpot('sales')).toBe(true)
    expect(canSyncHubSpot('interview')).toBe(false)
  })
})
