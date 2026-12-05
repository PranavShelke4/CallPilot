import { describe, expect, it } from 'vitest'
import { explainableClipboard, extractTerms, MAX_TERM_CHIPS, TermTracker } from './terms'

const terms = (text: string, vocab: string[] = []) => extractTerms(text, vocab).map((t) => t.term)

describe('extractTerms', () => {
  it('finds acronyms, product names, names mid-sentence and technical words', () => {
    expect(
      terms(
        'We moved our API to Kubernetes last year. How would you hit a p95 under 200 ms on PostgreSQL at Goldman Sachs?'
      )
    ).toEqual(['API', 'Kubernetes', 'p95', 'PostgreSQL', 'Goldman Sachs'])
  })

  it('skips sentence starts, everyday capitals and common upper-case words', () => {
    expect(terms('So tell me about yourself. Great, thanks! I joined in March, OK?')).toEqual([])
    expect(terms('Can you walk me through it? We use kafka and redis.')).toEqual(['kafka', 'redis'])
  })

  it('a capitalised word starting a sentence counts when it is a multi-word name', () => {
    expect(terms('Google Cloud is our main provider.')).toEqual(['Google Cloud'])
    expect(terms('Stripe is great.')).toEqual([])
    expect(terms('We pay with Stripe.')).toEqual(['Stripe'])
  })

  it('vocabulary terms are matched case-insensitively, with their own spelling, first', () => {
    const found = extractTerms('our flux model on the acme platform', [
      'Flux',
      'Acme Platform',
      'x'
    ])
    expect(found.map((f) => [f.term, f.kind])).toEqual([
      ['Flux', 'vocabulary'],
      ['Acme Platform', 'vocabulary']
    ])
    expect(found[0]!.context).toBe('our flux model on the acme platform')
  })

  it('does not repeat a word inside a name already found', () => {
    expect(terms('We run on Google Cloud and Cloud is fine.')).toEqual(['Google Cloud'])
  })
})

describe('TermTracker', () => {
  it('most recent first, partials replaced by the final, removed segments dropped', () => {
    const t = new TermTracker()
    expect(t.update('a', 'We use Kafka.', 1, [])).toBe(true)
    expect(t.update('b', 'And the SLA is tight', 2, [])).toBe(true)
    expect(t.chips().map((c) => c.term)).toEqual(['SLA', 'Kafka'])
    // The partial "Kafla" corrected: same chips, so no change reported.
    expect(t.update('b', 'And the SLA is tight.', 3, [])).toBe(false)
    // Kafka mentioned again: it moves to the front.
    t.update('c', 'Back to Kafka.', 4, [])
    expect(t.chips().map((c) => c.term)).toEqual(['Kafka', 'SLA'])
    t.remove('c')
    t.remove('a')
    expect(t.chips().map((c) => c.term)).toEqual(['SLA'])
    t.reset()
    expect(t.chips()).toEqual([])
  })

  it('keeps the vocabulary spelling and caps the list', () => {
    const t = new TermTracker()
    t.update('a', 'We use graphql.', 1, ['GraphQL'])
    t.update('b', 'Our graphql layer.', 2, [])
    expect(t.chips()[0]).toMatchObject({ term: 'GraphQL', kind: 'vocabulary', lastSeen: 2 })
    const many = Array.from({ length: 12 }, (_, i) => `ACR${String.fromCharCode(65 + i)}`)
    many.forEach((w, i) => t.update(`m${i}`, `the ${w} thing`, 10 + i, []))
    expect(t.chips()).toHaveLength(MAX_TERM_CHIPS)
    expect(t.chips()[0]!.term).toBe('ACRL')
  })
})

describe('explainableClipboard', () => {
  it('offers words and short phrases', () => {
    expect(explainableClipboard('  idempotency ')).toBe('idempotency')
    expect(explainableClipboard('eventual\nconsistency')).toBe('eventual consistency')
    expect(explainableClipboard('Total addressable market')).toBe('Total addressable market')
  })

  it('skips paragraphs, links, numbers, code and things that look like secrets', () => {
    expect(explainableClipboard('x'.repeat(400))).toBeNull()
    expect(explainableClipboard('a\nb\nc\nd')).toBeNull()
    expect(explainableClipboard('https://example.com/a')).toBeNull()
    expect(explainableClipboard('me@example.com')).toBeNull()
    expect(explainableClipboard('12,345.00')).toBeNull()
    expect(explainableClipboard('const x = 1;')).toBeNull()
    expect(explainableClipboard('Hunter2!pass')).toBeNull()
    expect(explainableClipboard('sk-abcdef1234567890abcd')).toBeNull()
    expect(explainableClipboard('Kubernetes')).toBe('Kubernetes')
  })
})
