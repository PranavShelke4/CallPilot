import { describe, expect, it } from 'vitest'
import {
  prepVocabulary,
  DEFAULT_STYLE,
  LANE_MODELS,
  SESSION_LANGUAGES,
  isDealType,
  modeForType,
  needsResume,
  sampleAnswer,
  sessionContextText,
  sttLanguage
} from './wizard'
import { LLM_CONFIG, LLM_PROVIDERS } from './llmModels'

describe('wizard rules', () => {
  it('maps session types to modes, deal steps and the resume requirement', () => {
    expect(modeForType('mock')).toBe('interview')
    expect(modeForType('client')).toBe('client-meeting')
    expect(modeForType('regular')).toBe('general')
    expect(isDealType('sales') && isDealType('client') && !isDealType('interview')).toBe(true)
    expect(needsResume('interview')).toBe(true)
    expect(needsResume('sales')).toBe(false)
  })

  it('offers 51 languages (50 + Hinglish) with unique codes', () => {
    expect(SESSION_LANGUAGES).toHaveLength(51)
    expect(new Set(SESSION_LANGUAGES.map((l) => l.code)).size).toBe(51)
  })

  it('uses the session language for speech-to-text when supported, else auto-detect', () => {
    expect(sttLanguage('hi', ['en', 'hi', 'multi'])).toBe('hi')
    expect(sttLanguage('sw', ['en', 'hi', 'multi'])).toBe('multi')
  })

  it('every lane names a real model of its provider', () => {
    for (const provider of LLM_PROVIDERS) {
      const ids = LLM_CONFIG[provider].models.map((m) => m.id)
      for (const model of Object.values(LANE_MODELS[provider])) expect(ids).toContain(model)
    }
  })
})

describe('sampleAnswer (live preview)', () => {
  it('changes with format and depth', () => {
    const bullets = sampleAnswer(
      { ...DEFAULT_STYLE, format: 'bullets', depth: 'concise' },
      'interview'
    )
    const expert = sampleAnswer(
      { ...DEFAULT_STYLE, format: 'bullets', depth: 'expert' },
      'interview'
    )
    const script = sampleAnswer({ ...DEFAULT_STYLE, format: 'full-script' }, 'interview')
    expect(bullets.match(/^- /gm)).toHaveLength(2)
    expect(expert.match(/^- /gm)).toHaveLength(4)
    expect(script).not.toMatch(/^- /m)
    expect(sampleAnswer({ ...DEFAULT_STYLE, format: 'script-bullets' }, 'sales')).toContain(
      '*Say:*'
    )
    expect(sampleAnswer(DEFAULT_STYLE, 'sales')).toContain('vendor')
  })
})

describe('sessionContextText', () => {
  it('writes the round, interviewers, job analysis and deal', () => {
    const text = sessionContextText({
      round: 'System design',
      interviewers: [
        { name: 'Ana', linkedin: '' },
        { name: ' ', linkedin: '' }
      ],
      jd: {
        mustHave: ['Go', 'SQL'],
        niceToHave: [],
        responsibilities: ['Own the ledger'],
        seniority: 'Senior',
        keywords: ['payments']
      },
      deal: null
    })
    expect(text).toBe(
      'Round: System design\nInterviewer(s): Ana\nSeniority: Senior\nMust have: Go; SQL\nResponsibilities: Own the ledger\nKeywords to use: payments'
    )
    expect(sessionContextText({})).toBe('')
  })
})

describe('prepVocabulary (speech-to-text keyterms)', () => {
  it('takes names, JD keywords and short skills; drops long phrases and duplicates', () => {
    expect(
      prepVocabulary({
        company: 'Stripe',
        role: 'Staff Engineer',
        interviewers: [
          { name: 'Priya Raman', linkedin: '' },
          { name: ' ', linkedin: '' }
        ],
        jd: {
          mustHave: ['Kafka', '5+ years building large payment systems'],
          niceToHave: ['kafka', 'Rust'],
          responsibilities: ['Own the ledger'],
          seniority: 'Staff',
          keywords: ['ledger', 'idempotency']
        },
        deal: null
      })
    ).toEqual(['Stripe', 'Priya Raman', 'ledger', 'idempotency', 'Kafka', 'Rust', 'Staff Engineer'])
  })

  it('uses the prospect and contact for sales calls', () => {
    expect(
      prepVocabulary({
        company: '',
        deal: {
          prospectCompany: 'Globex',
          contact: 'Hank Scorpio',
          painPoints: [],
          offer: '',
          pricingNotes: '',
          objections: []
        }
      })
    ).toEqual(['Globex', 'Hank Scorpio'])
  })
})
