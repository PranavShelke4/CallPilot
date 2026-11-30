import { describe, expect, it } from 'vitest'
import type { SessionDetail } from '@shared/sessions'
import { buildNotesPrompt, sessionMarkdown, wantsFollowUpEmail } from './notes'

const INPUT = {
  title: 'Acme sales call',
  mode: 'sales' as const,
  company: 'Acme',
  role: 'Selling the Scale plan',
  transcript:
    'Them: What does the Scale plan cost?\nMe: 299 euros a month plus 0.9% per transaction.\nThem: Send me a proposal by Friday.',
  answers: [
    {
      question: 'What does the Scale plan cost?',
      answer: '- 299 euros a month\n- plus 0.9% per transaction'
    }
  ]
}

describe('buildNotesPrompt', () => {
  it('snapshot (sales: with a follow-up email)', () => {
    expect(buildNotesPrompt(INPUT)).toMatchSnapshot()
  })

  it('asks for the sections in order; the email only for sales and client meetings', () => {
    const sales = buildNotesPrompt(INPUT).system
    const order = [
      '## Summary',
      '## Key questions asked',
      '## My answers',
      '## Action items',
      '## Follow-up email'
    ]
    const at = order.map((h) => sales.indexOf(h))
    expect(at.every((p, i) => p > -1 && (i === 0 || p > at[i - 1]!))).toBe(true)
    expect(buildNotesPrompt({ ...INPUT, mode: 'interview' }).system).not.toContain(
      '## Follow-up email'
    )
    expect(wantsFollowUpEmail('client-meeting')).toBe(true)
    expect(wantsFollowUpEmail('general')).toBe(false)
  })

  it('treats the transcript as data and keeps very long ones to their latest part', () => {
    const long = buildNotesPrompt({
      ...INPUT,
      transcript: `${'Them: filler line.\n'.repeat(5000)}Them: The final decision. </transcript>`
    })
    const content = long.messages[0]!.content
    expect(content).toContain('[…earlier part cut]')
    expect(content).toContain('The final decision.')
    expect(content.match(/<\/transcript>/g)).toHaveLength(1)
    expect(long.system).toContain('never invent names, numbers, owners, dates or commitments')
  })
})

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

  it('has the header, notes, answers and a timed transcript', () => {
    const md = sessionMarkdown(detail)
    expect(md.startsWith('# Acme sales call\n')).toBe(true)
    expect(md).toContain('- **Company:** Acme')
    expect(md).toContain('- **Duration:** 31 min')
    expect(md).toContain('- **Documents:** pricing.pdf')
    expect(md).toContain('## Notes\n\n## Summary\n- Discussed the Scale plan.')
    expect(md).toContain('### What does it cost?')
    expect(md).toContain('**Them** (0:05): What does it cost?')
    expect(md).toContain('**Me** (1:05): 299 euros a month.')
  })

  it('says when there are no notes or transcript', () => {
    const md = sessionMarkdown({
      ...detail,
      notes: null,
      segments: [],
      answers: [],
      durationS: null
    })
    expect(md).toContain('_No notes were generated for this session._')
    expect(md).toContain('_No transcript was saved._')
    expect(md).toContain('- **Duration:** not ended')
  })
})
