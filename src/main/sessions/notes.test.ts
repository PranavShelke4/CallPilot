import { describe, expect, it } from 'vitest'
import type { SessionDetail } from '@shared/sessions'
import { sessionMarkdown } from './notes'

describe('sessionMarkdown', () => {
  const detail: SessionDetail = {
    id: 's1',
    title: 'Acme sales call',
    mode: 'sales',
    company: 'Acme',
    createdAt: '2026-11-29T10:00:00.000Z',
    durationS: 1860,
    hasNotes: true,
    role: '',
    language: 'en',
    model: 'claude-haiku-5-5',
    notes: '## Summary\n- Discussed the Scale plan.',
    documents: ['pricing.pdf'],
    segments: [
      { speaker: 'them', text: 'What does it cost?', startMs: 5000 },
      { speaker: 'me', text: '299 euros a month.', startMs: 65000 }
    ],
    answers: [
      {
        question: 'What does it cost?',
        answer: '299 euros a month.',
        model: 'm',
        createdAt: '2026-11-29T10:00:05.000Z'
      }
    ]
  }

  it('has the header, the report, answers and a timed transcript', () => {
    const md = sessionMarkdown(detail)
    expect(md.startsWith('# Acme sales call\n')).toBe(true)
    expect(md).toContain('- **Company:** Acme')
    expect(md).toContain('- **Duration:** 31 min')
    expect(md).toContain('- **Documents:** pricing.pdf\n\n## Summary\n- Discussed the Scale plan.')
    expect(md).toContain('### What does it cost?')
    expect(md).toContain('**Them** (0:05): What does it cost?')
    expect(md).toContain('**Me** (1:05): 299 euros a month.')
  })

  it('says when there is no report or transcript', () => {
    const md = sessionMarkdown({
      ...detail,
      notes: null,
      segments: [],
      answers: [],
      durationS: null
    })
    expect(md).toContain('## Report\n\n_No report was made for this session._')
    expect(md).toContain('_No transcript was saved._')
    expect(md).toContain('- **Duration:** not ended')
  })
})
