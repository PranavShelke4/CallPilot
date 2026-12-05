import { describe, expect, it, vi } from 'vitest'
import { bestMatch, StoredAnswerBank, textSimilarity, type BankEntry } from './answerBank'

const entry = (patch: Partial<BankEntry> = {}): BankEntry => ({
  id: 'b1',
  question: 'Tell me about yourself',
  answer: 'I build payment systems.',
  embedding: [1, 0, 0],
  embedModel: 'emb-1',
  ...patch
})

describe('bestMatch', () => {
  it('uses text similarity, or the embedding when it is closer and from the same model', () => {
    expect(textSimilarity('Tell me about yourself?', 'tell me about yourself')).toBe(1)
    const entries = [entry(), entry({ id: 'b2', question: 'Why Stripe?', embedding: [0, 1, 0] })]
    expect(bestMatch('Why do you want Stripe', entries, null)?.question).toBe('Why Stripe?')
    const hit = bestMatch('Walk me through your background', entries, {
      model: 'emb-1',
      vector: [0.99, 0.1, 0]
    })
    expect(hit?.question).toBe('Tell me about yourself')
    expect(hit!.score).toBeGreaterThan(0.95)
    // Another model's embeddings aren't comparable.
    const other = bestMatch('Walk me through your background', entries, {
      model: 'emb-2',
      vector: [0.99, 0.1, 0]
    })
    expect(other!.score).toBeLessThan(0.6)
    expect(bestMatch('x', [], null)).toBeNull()
  })
})

describe('StoredAnswerBank', () => {
  const make = (entries: BankEntry[], embed = vi.fn()) => {
    const load = vi.fn(async () => entries)
    const bank = new StoredAnswerBank({ load, embed, threshold: () => 0.85, timeoutMs: 30 })
    return { bank, load, embed }
  }

  it('an empty bank answers at once without embedding', async () => {
    const { bank, embed } = make([])
    expect(await bank.match('Tell me about yourself')).toBeNull()
    expect(embed).not.toHaveBeenCalled()
  })

  it('a close text match skips the embedding; the entries are loaded once', async () => {
    const { bank, embed, load } = make([entry()])
    const hit = await bank.match('Tell me about yourself.')
    expect(hit).toMatchObject({ answer: 'I build payment systems.', score: 1 })
    await bank.match('tell me about yourself')
    expect(embed).not.toHaveBeenCalled()
    expect(load).toHaveBeenCalledTimes(1)
    bank.invalidate()
    await bank.match('tell me about yourself')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('otherwise embeds the question', async () => {
    const embed = vi.fn(async () => ({ model: 'emb-1', vector: new Float32Array([1, 0, 0]) }))
    const { bank } = make([entry()], embed)
    const hit = await bank.match('Walk me through your background')
    expect(embed).toHaveBeenCalledOnce()
    expect(hit!.score).toBeCloseTo(1)
  })

  it('slow or failing embeddings fall back to the text match', async () => {
    const slow = vi.fn(
      (_q: string, signal: AbortSignal) =>
        new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('x')))
        )
    )
    const { bank } = make([entry()], slow)
    const hit = await bank.match('Walk me through your background')
    expect(hit!.score).toBeLessThan(0.85)
    expect(slow.mock.calls[0]![1].aborted).toBe(true)

    const failing = vi.fn(async () => {
      throw new Error('no key')
    })
    expect((await make([entry()], failing).bank.match('Something else'))?.question).toBe(
      'Tell me about yourself'
    )
  })

  it('a failed load is retried next time', async () => {
    const load = vi
      .fn<() => Promise<BankEntry[]>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([entry()])
    const bank = new StoredAnswerBank({ load, threshold: () => 0.85 })
    expect(await bank.match('Tell me about yourself')).toBeNull()
    expect((await bank.match('Tell me about yourself'))?.score).toBe(1)
  })
})
