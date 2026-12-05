import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildExplainMessages,
  CLIPBOARD_POLL_MS,
  ClipboardWatcher,
  EXPLAIN_PROFILE_CHARS,
  parseExplanation,
  TermExplainer
} from './explainer'

describe('explain prompt', () => {
  it('sends the term, where it was heard, the situation and the profile (capped)', () => {
    const [msg] = buildExplainMessages('Kafka', 'We stream events through Kafka.', {
      profile: `Built a Kafka pipeline at Acme. ${'x'.repeat(EXPLAIN_PROFILE_CHARS)}`,
      company: 'Stripe',
      role: 'Backend engineer',
      mode: 'Interview'
    })
    expect(msg!.content).toContain('Term: Kafka')
    expect(msg!.content).toContain('Heard in: "We stream events through Kafka."')
    expect(msg!.content).toContain(
      'Conversation: Interview\nCompany: Stripe\nRole: Backend engineer'
    )
    expect(msg!.content).toContain("User's profile:\nBuilt a Kafka pipeline at Acme.")
    expect(msg!.content.length).toBeLessThan(EXPLAIN_PROFILE_CHARS + 300)
  })

  it('without a profile, says the relation must be empty; copied text has no "heard in"', () => {
    const [msg] = buildExplainMessages('idempotency', 'idempotency', {})
    expect(msg!.content).not.toContain('Heard in')
    expect(msg!.content).toContain('relation must be empty')
  })

  it('parses the reply; an empty or "none" relation is null; plain text is the explanation', () => {
    expect(
      parseExplanation(
        'SLA',
        '{"explanation":"  A promised\\nuptime level. ","relation":"You ran the on-call rota at Acme."}'
      )
    ).toEqual({
      term: 'SLA',
      explanation: 'A promised uptime level.',
      relation: 'You ran the on-call rota at Acme.'
    })
    expect(parseExplanation('SLA', '{"explanation":"x","relation":""}').relation).toBeNull()
    expect(parseExplanation('SLA', '{"explanation":"x","relation":"None"}').relation).toBeNull()
    expect(parseExplanation('SLA', 'Service level agreement.')).toMatchObject({
      explanation: 'Service level agreement.',
      relation: null
    })
    expect(() => parseExplanation('SLA', '{"explanation":""}')).toThrow('No explanation')
  })
})

describe('TermExplainer', () => {
  it('asks the fast lane in JSON mode once per term (case-insensitive), retries after a failure', async () => {
    const complete = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue('{"explanation":"A log.","relation":""}')
    const explainer = new TermExplainer({ complete, context: () => ({}) })

    await expect(explainer.explain('Kafka')).rejects.toThrow('timeout')
    const [a, b] = await Promise.all([explainer.explain('Kafka'), explainer.explain(' kafka ')])
    expect(a).toEqual({ term: 'Kafka', explanation: 'A log.', relation: null })
    expect(b).toBe(a)
    expect(complete).toHaveBeenCalledTimes(2)
    expect(complete.mock.calls[1]![0]).toMatchObject({
      json: { name: 'term_explanation' },
      maxTokens: expect.any(Number)
    })

    explainer.reset()
    await explainer.explain('Kafka')
    expect(complete).toHaveBeenCalledTimes(3)
    await expect(explainer.explain('   ')).rejects.toThrow('Nothing to explain')
  })
})

describe('ClipboardWatcher', () => {
  afterEach(() => vi.useRealTimers())

  const setup = (initial: string) => {
    let text = initial
    let visible = true
    const offers: string[] = []
    const watcher = new ClipboardWatcher({
      read: () => Promise.resolve(text),
      onCopy: (t) => offers.push(t),
      isOwnCopy: (t) => t === 'my answer',
      canOffer: () => visible
    })
    return {
      watcher,
      offers,
      copy: (t: string) => (text = t),
      hide: () => (visible = false)
    }
  }

  it('offers new short copies only: not what was there at start, our own copies or secrets', async () => {
    vi.useFakeTimers()
    const { watcher, offers, copy, hide } = setup('old text')
    watcher.start()
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS)
    expect(offers).toEqual([])

    copy('idempotency')
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS)
    expect(offers).toEqual(['idempotency'])
    // Unchanged: not offered again.
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS * 3)
    expect(offers).toHaveLength(1)

    copy('my answer')
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS)
    copy('Hunter2!pass')
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS)
    hide()
    copy('sharding')
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS)
    expect(offers).toEqual(['idempotency'])
  })

  it('stops reading when turned off', async () => {
    vi.useFakeTimers()
    const read = vi.fn(() => Promise.resolve('x'))
    const watcher = new ClipboardWatcher({
      read,
      onCopy: () => {},
      isOwnCopy: () => false,
      canOffer: () => true
    })
    watcher.start()
    expect(watcher.running).toBe(true)
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS * 2)
    watcher.stop()
    const calls = read.mock.calls.length
    await vi.advanceTimersByTimeAsync(CLIPBOARD_POLL_MS * 5)
    expect(read).toHaveBeenCalledTimes(calls)
    expect(watcher.running).toBe(false)
  })
})
