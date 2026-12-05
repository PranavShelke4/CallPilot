import { describe, expect, it } from 'vitest'
import { contextLabels, storyText } from '@shared/context'
import { buildPackMessages, hasPackInputs, packSystem, parsePack, type PackInput } from './pack'

const input = (patch: Partial<PackInput> = {}): PackInput => ({
  mode: 'interview',
  company: 'Stripe',
  role: 'Backend engineer',
  round: 'Technical',
  interviewers: ['Priya N.'],
  jd: {
    mustHave: ['Go', 'Distributed systems'],
    niceToHave: ['Kafka'],
    responsibilities: ['Own the payouts service'],
    seniority: 'Senior',
    keywords: []
  },
  deal: null,
  details: 'Panel of two.',
  profile: 'Acme (2021–now): led the payments migration, cut p95 by 40%.',
  docs: [{ name: 'notes.md', text: 'Stripe values writing.' }],
  ...patch
})

describe('context pack prompt', () => {
  it('sends the session, JD, profile and documents', () => {
    const [msg] = buildPackMessages(input())
    const c = msg!.content
    expect(c).toContain(
      'Company: Stripe\nRole: Backend engineer\nRound: Technical\nInterviewers: Priya N.'
    )
    expect(c).toContain('Must-have:\n- Go\n- Distributed systems')
    expect(c).toContain('led the payments migration')
    expect(c).toContain('[notes.md]\nStripe values writing.')
  })

  it('without a profile, says stories must be empty; sales asks for needs and contacts', () => {
    expect(buildPackMessages(input({ profile: '' }))[0]!.content).toContain('stories must be empty')
    const sales = packSystem('sales')
    expect(sales).toContain('the prospect')
    expect(sales).toContain('named contact')
    expect(packSystem('interview')).toContain('never invent their background')
  })

  it('needs something to build from', () => {
    expect(hasPackInputs(input())).toBe(true)
    expect(
      hasPackInputs(
        input({
          company: '',
          role: '',
          jd: null,
          details: '',
          profile: '',
          docs: [],
          interviewers: []
        })
      )
    ).toBe(false)
  })
})

describe('parsePack', () => {
  it('normalises the reply: ids for stories, unknown strengths are partial, empty rows dropped', () => {
    const pack = parsePack(
      `Here you go: ${JSON.stringify({
        company: { name: 'Stripe', summary: '  Payments\n infrastructure. ', points: ['APIs', ''] },
        people: [
          { name: 'Priya N.', brief: 'Runs the technical round.', tips: ['Be concrete'] },
          { name: '' }
        ],
        roleMap: [
          { requirement: 'Go', evidence: 'Payouts in Go at Acme', strength: 'strong' },
          { requirement: 'Kafka', evidence: 'Used RabbitMQ; similar model', strength: 'maybe' },
          { requirement: '', evidence: 'x', strength: 'gap' }
        ],
        stories: [
          {
            title: 'Payments migration',
            situation: 'S',
            action: 'A',
            result: 'R',
            tags: ['impact']
          },
          { title: 'Empty', situation: '', action: '', result: '', tags: [] }
        ],
        questions: ['How is the payouts team measured?']
      })}`
    )
    expect(pack.company).toEqual({
      name: 'Stripe',
      summary: 'Payments infrastructure.',
      points: ['APIs']
    })
    expect(pack.people).toHaveLength(1)
    expect(pack.roleMap.map((r) => r.strength)).toEqual(['strong', 'partial'])
    expect(pack.stories).toEqual([
      {
        id: 's1',
        title: 'Payments migration',
        situation: 'S',
        action: 'A',
        result: 'R',
        tags: ['impact']
      }
    ])
    expect(storyText(pack.stories[0]!)).toBe(
      'Payments migration\nSituation: S\nAction: A\nResult: R'
    )
    expect(pack.questions).toEqual(['How is the payouts team measured?'])
  })

  it('throws on non-JSON or an empty pack', () => {
    expect(() => parsePack('sorry')).toThrow('valid JSON')
    expect(() =>
      parsePack(
        '{"company":{"name":"","summary":"","points":[]},"people":[],"roleMap":[],"stories":[],"questions":[]}'
      )
    ).toThrow('empty')
  })
})

describe('contextLabels', () => {
  it('names the sections for the session type', () => {
    expect(contextLabels('interview')).toMatchObject({
      people: 'Interviewer brief',
      roleMap: 'Role map'
    })
    expect(contextLabels('sales')).toMatchObject({
      company: 'Prospect brief',
      roleMap: 'Needs map'
    })
  })
})
