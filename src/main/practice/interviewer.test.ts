import { describe, expect, it } from 'vitest'
import {
  buildInterviewerMessages,
  interviewerSystem,
  parseInterviewerReply,
  type InterviewContext
} from './interviewer'

const ctx = (patch: Partial<InterviewContext> = {}): InterviewContext => ({
  mode: 'behavioral',
  company: 'Stripe',
  role: 'Backend engineer',
  round: 'Hiring manager',
  interviewers: ['Priya N.'],
  jd: {
    mustHave: ['Go', 'Distributed systems'],
    niceToHave: [],
    responsibilities: ['Own payouts'],
    seniority: 'Senior',
    keywords: []
  },
  jdText: '',
  resume: 'Acme: led the payments migration.',
  ...patch
})

describe('interviewer prompt', () => {
  it('has rules per mode and speaks plainly', () => {
    expect(interviewerSystem('behavioral')).toContain('STAR')
    expect(interviewerSystem('technical')).toContain('without code')
    expect(interviewerSystem('rapid')).toContain('Never ask follow-ups')
    expect(interviewerSystem('mixed')).toContain('read aloud by text-to-speech')
  })

  it('opens with a greeting and question 1', () => {
    const [m] = buildInterviewerMessages(ctx(), [], {
      allowed: ['question'],
      questionNumber: 1,
      questionTotal: 5,
      first: true
    })
    expect(m!.content).toContain('Company: Stripe')
    expect(m!.content).toContain('Must-have: Go; Distributed systems')
    expect(m!.content).toContain('<resume>\nAcme: led the payments migration.')
    expect(m!.content).toContain('ask main question 1 of 5')
  })

  it('sends the conversation and the kinds allowed; the JD text when not analysed', () => {
    const [m] = buildInterviewerMessages(
      ctx({ jd: null, jdText: 'We need Go.' }),
      [
        { role: 'interviewer', text: 'Tell me about a conflict.' },
        { role: 'me', text: '' }
      ],
      { allowed: ['question', 'followup'], questionNumber: 2, questionTotal: 5, first: false }
    )
    expect(m!.content).toContain('<job>\nWe need Go.')
    expect(m!.content).toContain('Interviewer: Tell me about a conflict.\nCandidate: (no answer)')
    expect(m!.content).toContain('kind "question" or "followup"')
    expect(m!.content).toContain('main question 2 of 5')
  })
})

describe('parseInterviewerReply', () => {
  it('parses, strips markdown, and coerces a kind that is not allowed', () => {
    expect(
      parseInterviewerReply('{"kind":"followup","say":"Why **that**?"}', ['followup'])
    ).toEqual({ kind: 'followup', say: 'Why that?' })
    expect(parseInterviewerReply('{"kind":"followup","say":"Next one."}', ['question'])).toEqual({
      kind: 'question',
      say: 'Next one.'
    })
    expect(parseInterviewerReply('What is a mutex?', ['question'])).toEqual({
      kind: 'question',
      say: 'What is a mutex?'
    })
    expect(() => parseInterviewerReply('{"kind":"question","say":""}', ['question'])).toThrow()
  })
})
