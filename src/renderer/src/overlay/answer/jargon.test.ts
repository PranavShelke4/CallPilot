import { describe, expect, it } from 'vitest'
import { jargonTerms } from './jargon'

describe('jargonTerms', () => {
  it('finds acronyms, code spans, versions and CamelCase terms', () => {
    const terms = jargonTerms(
      'Use a token bucket in Redis behind the API gateway. Return `429` and keep p95 latency low; PostgreSQL stores the SLA data. The API is public.'
    )
    expect(terms).toEqual(expect.arrayContaining(['API', '429', 'p95', 'PostgreSQL', 'SLA']))
  })

  it('ignores code blocks and plain words', () => {
    expect(jargonTerms('```python\nAPI = 1\n```\nJust a normal sentence here.')).toEqual([])
  })

  it('caps the number of chips', () => {
    expect(jargonTerms('API SLA HTTP TLS DNS CDN SQL JWT', 3)).toHaveLength(3)
  })
})
