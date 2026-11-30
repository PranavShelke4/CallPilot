import { describe, expect, it } from 'vitest'
import { chunkText, cosine, extractKeywords, topK } from './text'

// A small fixture: three distinct topics, each a few paragraphs long.
const FIXTURE = [
  '# Acme Payments: company handbook',
  'Acme Payments processes card transactions for online merchants across Europe. The platform handles about 4,000 payments per second at peak, built on Go services and PostgreSQL.',
  'Settlement runs nightly. Funds reach merchants within two business days. Chargebacks are handled by the risk team, which reviews disputed payments within 48 hours.',
  '## Pricing',
  'The Starter plan costs 1.4% plus 20 cents per transaction with no monthly fee. The Scale plan is 0.9% plus 15 cents per transaction and costs 299 euros per month. Enterprise pricing is negotiated and includes a dedicated account manager.',
  'Annual contracts on the Scale plan get two months free. Volume discounts start at 10 million euros processed per year.',
  '## Engineering culture',
  'Engineers deploy to production many times a day behind feature flags. Every change needs one code review. On-call rotations are weekly and paged incidents get a blameless postmortem within five days.',
  'The stack is Go, Kafka, PostgreSQL and Kubernetes on AWS. Frontend teams use TypeScript and React.'
].join('\n\n')

/** Deterministic stand-in for an embedding model: bag of words hashed into 256 buckets. */
function fakeEmbed(text: string): Float32Array {
  const v = new Float32Array(256)
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (word.length < 3) continue
    let h = 0
    for (const c of word) h = (h * 31 + c.charCodeAt(0)) >>> 0
    v[h % 256]! += 1
  }
  return v
}

describe('chunkText', () => {
  it('keeps short documents in one chunk', () => {
    expect(chunkText('One paragraph.\n\nAnother one.')).toEqual(['One paragraph.\n\nAnother one.'])
  })

  it('splits on paragraph boundaries near the target size, with overlap', () => {
    const chunks = chunkText(FIXTURE, 60, 10) // ~240 characters per chunk
    expect(chunks.length).toBeGreaterThan(3)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(240 + 40 + 2)
    // Each chunk after the first starts with words from the end of the previous one.
    for (let i = 1; i < chunks.length; i++) {
      const firstWords = chunks[i]!.split(/\s+/).slice(0, 2).join(' ')
      expect(chunks[i - 1]!).toContain(firstWords)
    }
    // Nothing is lost.
    for (const word of ['Settlement', 'Chargebacks', 'postmortem', 'TypeScript']) {
      expect(chunks.some((c) => c.includes(word))).toBe(true)
    }
  })

  it('cuts a single huge sentence instead of producing an oversized chunk', () => {
    const chunks = chunkText('x'.repeat(5000), 500, 50)
    expect(chunks.every((c) => c.length <= 2000 + 200 + 2)).toBe(true)
    expect(chunks.join('').replace(/\s/g, '').length).toBeGreaterThanOrEqual(5000)
  })

  it('ignores empty input', () => {
    expect(chunkText('  \n\n  ')).toEqual([])
  })
})

describe('retrieval (cosine top-k)', () => {
  const chunks = chunkText(FIXTURE, 80, 10).map((text) => ({ text, embedding: fakeEmbed(text) }))
  const ask = (question: string, k = 1) =>
    topK(fakeEmbed(question), chunks, k, 0).map((r) => r.item.text)

  it('finds the chunk that answers the question', () => {
    expect(ask('How much does the Scale plan cost per month?')[0]).toContain('299 euros')
    expect(ask('How long until merchants get their settlement funds?')[0]).toContain(
      'two business days'
    )
    expect(ask('What happens after a paged incident on-call?')[0]).toContain('postmortem')
  })

  it('returns at most k results, best first, above the minimum score', () => {
    const results = topK(fakeEmbed('pricing plan transaction fee'), chunks, 4)
    expect(results.length).toBeLessThanOrEqual(4)
    for (let i = 1; i < results.length; i++)
      expect(results[i - 1]!.score).toBeGreaterThanOrEqual(results[i]!.score)
    expect(topK(fakeEmbed('zebra giraffe safari'), chunks, 4, 0.2)).toEqual([])
  })

  it('cosine is 1 for identical vectors and 0 for orthogonal ones', () => {
    expect(cosine([1, 2, 3], [1, 2, 3])).toBeCloseTo(1)
    expect(cosine([1, 0], [0, 1])).toBe(0)
    expect(cosine([0, 0], [1, 1])).toBe(0)
  })
})

describe('extractKeywords', () => {
  it('picks company, product and technical terms for the speech-to-text vocabulary', () => {
    const words = extractKeywords([FIXTURE])
    for (const term of ['Acme Payments', 'PostgreSQL', 'TypeScript', 'AWS', 'Kafka']) {
      expect(words).toContain(term)
    }
    for (const generic of ['The', 'Engineering', 'Pricing']) expect(words).not.toContain(generic)
  })

  it('ranks by frequency and respects the limit', () => {
    expect(
      extractKeywords(['Acme Cloud is fast. Acme Cloud scales. We also like Zephyr.'], 1)
    ).toEqual(['Acme Cloud'])
    expect(extractKeywords([FIXTURE], 5)).toHaveLength(5)
  })
})
