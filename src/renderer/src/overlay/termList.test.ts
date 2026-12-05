import { describe, expect, it } from 'vitest'
import { mergeTerms } from './termList'

describe('mergeTerms', () => {
  it("puts Them's terms first, then the answer's new ones, without duplicates, capped", () => {
    const chips = [
      { term: 'Kafka', kind: 'technical' as const, lastSeen: 2, context: 'We use Kafka.' },
      { term: 'SLA', kind: 'acronym' as const, lastSeen: 1, context: 'The SLA is tight.' }
    ]
    expect(mergeTerms(chips, ['kafka', 'CQRS'])).toEqual([
      { term: 'Kafka', context: 'We use Kafka.', fromAnswer: false },
      { term: 'SLA', context: 'The SLA is tight.', fromAnswer: false },
      { term: 'CQRS', fromAnswer: true }
    ])
    expect(mergeTerms(chips, ['A1', 'B2', 'C3'], 3)).toHaveLength(3)
  })
})
