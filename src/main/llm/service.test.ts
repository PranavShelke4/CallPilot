import { describe, expect, it, vi } from 'vitest'
import { LLM_CONFIG } from '@shared/llmModels'
import { cacheKeyFor, LIVE_RETRIES, LlmService, type Selection } from './service'
import { LlmError, type LlmProvider, type LlmStreamRequest } from './types'

type Script = (req: LlmStreamRequest, attempt: number) => AsyncIterable<string>

function fakeProvider(script: Script, vision = (m: string) => m !== 'text-only-model') {
  const calls: LlmStreamRequest[] = []
  const provider: LlmProvider = {
    stream: (req) => {
      calls.push(req)
      return script(req, calls.length - 1)
    },
    listModels: async () => [],
    supportsVision: vision,
    warm: async () => 12
  }
  return { provider, calls }
}

function service(
  provider: LlmProvider | null,
  selection: Selection = { provider: 'anthropic', model: 'claude-opus-5-5' },
  extra = {}
) {
  return new LlmService({
    providerFor: () => provider,
    selection: () => selection,
    sleep: async () => {}, // no real waiting in tests
    random: () => 0.5,
    ...extra
  })
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let out = ''
  for await (const chunk of stream) out += chunk
  return out
}

const REQ = { system: 'Be brief.', messages: [{ role: 'user' as const, content: 'Hi' }] }

describe('LlmService', () => {
  it('streams text and logs provider-reported usage', async () => {
    const { provider, calls } = fakeProvider(async function* (req) {
      yield 'Hel'
      yield 'lo'
      req.onUsage?.({ inputTokens: 42, outputTokens: 7 })
    })
    const svc = service(provider)
    expect(await collect(svc.assist(REQ))).toBe('Hello')
    expect(calls[0]).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'Be brief.',
      maxTokens: 1024
    })
    expect(svc.getUsage()).toEqual([
      expect.objectContaining({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        inputTokens: 42,
        outputTokens: 7,
        estimated: false,
        status: 'ok',
        retries: 0
      })
    ])
  })

  it('reports each request’s usage to onUsage (the cost guard)', async () => {
    const { provider } = fakeProvider(async function* (req) {
      yield 'ok'
      req.onUsage?.({ inputTokens: 5, outputTokens: 2 })
    })
    const seen: { model: string; inputTokens: number; purpose: string }[] = []
    const svc = service(provider, undefined, {
      onUsage: (e: (typeof seen)[number]) => seen.push(e)
    })
    await collect(svc.assist(REQ))
    await svc.complete({ ...REQ, maxTokens: 10 })
    expect(seen).toMatchObject([
      { model: 'claude-opus-5-5', inputTokens: 5, purpose: 'answer' },
      { purpose: 'classify' }
    ])
  })

  it('estimates usage when the provider reports none', async () => {
    const { provider } = fakeProvider(async function* () {
      yield 'x'.repeat(40)
    })
    const svc = service(provider)
    await collect(
      svc.assist({ system: 'a'.repeat(40), messages: [{ role: 'user', content: 'b'.repeat(40) }] })
    )
    expect(svc.getUsage()[0]).toMatchObject({ estimated: true, outputTokens: 10, inputTokens: 20 })
  })

  it('a new assist cancels the previous one', async () => {
    let release: () => void = () => {}
    const { provider, calls } = fakeProvider(async function* (req, attempt) {
      if (attempt === 0) {
        yield 'first…'
        await new Promise<void>((resolve) => {
          release = resolve
          if (req.signal.aborted) return resolve() // aborted while paused at the yield
          req.signal.addEventListener('abort', () => resolve())
        })
        if (req.signal.aborted) throw new LlmError('aborted', 'cancelled')
        yield 'never'
      } else {
        yield 'second'
      }
    })
    const svc = service(provider)
    const first = svc.assist(REQ)[Symbol.asyncIterator]()
    expect((await first.next()).value).toBe('first…')
    const second = collect(svc.assist(REQ))
    await expect(first.next()).rejects.toMatchObject({ kind: 'aborted' })
    expect(await second).toBe('second')
    expect(calls[0]!.signal.aborted).toBe(true)
    expect(svc.getUsage().map((u) => u.status)).toEqual(['cancelled', 'ok'])
    release()
  })

  it('retries a live answer once on 429 / 5xx, honouring a short Retry-After', async () => {
    const sleep = vi.fn((ms: number) => Promise.resolve(void ms))
    const { provider, calls } = fakeProvider(async function* (_req, attempt) {
      if (attempt === 0) throw new LlmError('rate_limit', 'Too many requests', 429, 1500)
      yield 'ok'
    })
    const svc = service(provider, undefined, { sleep })
    expect(await collect(svc.assist(REQ))).toBe('ok')
    expect(calls).toHaveLength(2)
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1500])
    expect(svc.getUsage()[0]).toMatchObject({ status: 'ok', retries: 1 })
  })

  it('caps the retry wait for a live answer and jitters it', async () => {
    const sleep = vi.fn((ms: number) => Promise.resolve(void ms))
    const flaky = (retryAfter?: number) =>
      fakeProvider(async function* (_req, attempt) {
        if (attempt === 0) throw new LlmError('server', 'Overloaded', 529, retryAfter)
        yield 'ok'
      })
    await collect(service(flaky(30_000).provider, undefined, { sleep }).assist(REQ))
    await collect(service(flaky().provider, undefined, { sleep, random: () => 0 }).assist(REQ))
    await collect(service(flaky().provider, undefined, { sleep, random: () => 1 }).assist(REQ))
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([2000, 300, 500])
  })

  it(`retries at most ${LIVE_RETRIES} time, then tries the other lane, then gives up`, async () => {
    // eslint-disable-next-line require-yield -- fails before producing anything
    const { provider, calls } = fakeProvider(async function* () {
      throw new LlmError('server', 'Down', 503)
    })
    const svc = service(provider)
    await expect(collect(svc.assist(REQ))).rejects.toMatchObject({ kind: 'server' })
    // quality lane, its one retry, then the fast lane (same provider here, its fast model)
    expect(calls.map((c) => c.model)).toEqual([
      'claude-opus-5-5',
      'claude-opus-5-5',
      LLM_CONFIG.anthropic.fastModel
    ])
    expect(svc.getUsage()[0]).toMatchObject({
      status: 'error',
      retries: 1,
      failoverFrom: 'anthropic/claude-opus-5-5'
    })
  })

  it('does not retry auth errors or errors after text has streamed', async () => {
    // eslint-disable-next-line require-yield -- fails before producing anything
    const auth = fakeProvider(async function* () {
      throw new LlmError('auth', 'Bad key', 401)
    })
    await expect(collect(service(auth.provider).assist(REQ))).rejects.toMatchObject({
      kind: 'auth'
    })
    expect(auth.calls).toHaveLength(1)

    const midStream = fakeProvider(async function* () {
      yield 'partial answer'
      throw new LlmError('server', 'Connection reset', 502)
    })
    await expect(collect(service(midStream.provider).assist(REQ))).rejects.toMatchObject({
      kind: 'server'
    })
    expect(midStream.calls).toHaveLength(1) // retrying would duplicate the text already shown
  })

  it('no first token within 6 s: the other lane answers (no retry on a timeout)', async () => {
    vi.useFakeTimers()
    const hang = (req: LlmStreamRequest) =>
      new Promise<never>((_, reject) =>
        req.signal.addEventListener('abort', () => reject(new LlmError('aborted', 'aborted')))
      )
    const quality = fakeProvider(async function* (req) {
      await hang(req)
      yield 'never'
    })
    const fast = fakeProvider(async function* () {
      yield 'from the fast lane'
    })
    const svc = new LlmService({
      providerFor: (id) => (id === 'groq' ? fast.provider : quality.provider),
      selection: () => ({ provider: 'anthropic', model: 'claude-opus-5-5' }),
      fastSelection: () => ({ provider: 'groq', model: 'llama-fast' }),
      sleep: async () => {},
      random: () => 0.5
    })
    const result = collect(svc.assist(REQ))
    await vi.advanceTimersByTimeAsync(5999)
    expect(fast.calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toBe('from the fast lane')
    expect(quality.calls).toHaveLength(1)
    expect(fast.calls[0]).toMatchObject({ model: 'llama-fast' })
    expect(svc.getUsage()[0]).toMatchObject({
      status: 'ok',
      provider: 'groq',
      model: 'llama-fast',
      failoverFrom: 'anthropic/claude-opus-5-5'
    })
    vi.useRealTimers()
  })

  it('times out for good when both lanes are the same', async () => {
    vi.useFakeTimers()
    const { provider, calls } = fakeProvider(async function* (req) {
      await new Promise<never>((_, reject) =>
        req.signal.addEventListener('abort', () => reject(new LlmError('aborted', 'aborted')))
      )
      yield 'never'
    })
    const lane = { provider: 'anthropic' as const, model: 'claude-opus-5-5' }
    const svc = service(provider, lane, { fastSelection: () => lane })
    const result = collect(svc.assist(REQ))
    const assertion = expect(result).rejects.toMatchObject({ kind: 'timeout' })
    await vi.advanceTimersByTimeAsync(6000)
    await assertion
    expect(calls).toHaveLength(1)
    vi.useRealTimers()
  })

  it("doesn't fail over to a lane that can't read the attached image", async () => {
    // eslint-disable-next-line require-yield -- fails before producing anything
    const quality = fakeProvider(async function* () {
      throw new LlmError('server', 'Down', 503)
    })
    const text = fakeProvider(
      async function* () {
        yield 'x'
      },
      () => false
    )
    const svc = new LlmService({
      providerFor: (id) => (id === 'groq' ? text.provider : quality.provider),
      selection: () => ({ provider: 'anthropic', model: 'claude-opus-5-5' }),
      fastSelection: () => ({ provider: 'groq', model: 'llama-fast' }),
      sleep: async () => {},
      random: () => 0.5
    })
    await expect(
      collect(svc.assist({ ...REQ, images: [Buffer.from([0x89, 0x50])] }))
    ).rejects.toMatchObject({ kind: 'server' })
    expect(text.calls).toHaveLength(0) // Groq has no vision model
  })

  it('marks llm_start and llm_first_token with the answer id, and records the TTFT', async () => {
    vi.useFakeTimers()
    const marks: string[] = []
    const { provider } = fakeProvider(async function* () {
      await new Promise((r) => setTimeout(r, 420))
      yield 'hi'
    })
    const svc = service(provider, undefined, {
      mark: (event: string, id: string) => marks.push(`${event}:${id}`)
    })
    const result = collect(svc.assist({ ...REQ, id: 'answer-1' }))
    await vi.advanceTimersByTimeAsync(420)
    await result
    expect(marks).toEqual(['llm_start:answer-1', 'llm_first_token:answer-1'])
    expect(svc.getUsage()[0]!.ttftMs).toBe(420)
    vi.useRealTimers()
  })

  it('passes the session prefix through untouched, with a stable cache key', async () => {
    const { provider, calls } = fakeProvider(async function* (req) {
      yield 'ok'
      req.onUsage?.({ inputTokens: 5000, outputTokens: 20, cachedInputTokens: 4096 })
    })
    const svc = service(provider)
    const prefix = 'You are a real-time assistant… <profile>…</profile>'
    await collect(svc.assist({ ...REQ, systemPrefix: prefix }))
    await collect(svc.assist({ ...REQ, systemPrefix: prefix, system: 'Different rules.' }))
    expect(calls[0]!.systemPrefix).toBe(prefix)
    expect(calls[1]!.systemPrefix).toBe(prefix)
    expect(calls[0]!.cacheKey).toBe(cacheKeyFor(prefix))
    expect(calls[1]!.cacheKey).toBe(calls[0]!.cacheKey)
    expect(cacheKeyFor('other')).not.toBe(calls[0]!.cacheKey)
    expect(svc.getUsage()[1]).toMatchObject({ cachedInputTokens: 4096 })
  })

  it('warms each distinct lane once and records its time to first token', async () => {
    const warmed: string[] = []
    const make = (ms: number): LlmProvider => ({
      stream: async function* () {},
      listModels: async () => [],
      supportsVision: () => true,
      warm: async (model) => {
        warmed.push(model)
        return ms
      }
    })
    const anthropic = make(310)
    const groq = make(95)
    const svc = new LlmService({
      providerFor: (id) => (id === 'groq' ? groq : anthropic),
      selection: () => ({ provider: 'anthropic', model: 'claude-opus-5-5' }),
      fastSelection: () => ({ provider: 'groq', model: 'llama-fast' })
    })
    expect(await svc.warmLanes()).toEqual([
      { lane: 'quality', provider: 'anthropic', model: 'claude-opus-5-5', ttftMs: 310 },
      { lane: 'fast', provider: 'groq', model: 'llama-fast', ttftMs: 95 }
    ])
    expect(svc.getUsage().map((u) => [u.purpose, u.ttftMs])).toEqual([
      ['warmup', 310],
      ['warmup', 95]
    ])

    const same = { provider: 'anthropic' as const, model: 'claude-opus-5-5' }
    const once = new LlmService({
      providerFor: () => anthropic,
      selection: () => same,
      fastSelection: () => same
    })
    warmed.length = 0
    expect(await once.warmLanes()).toHaveLength(1)
    expect(warmed).toEqual(['claude-opus-5-5'])
  })

  it('times out when the stream stalls mid-answer (no retry)', async () => {
    vi.useFakeTimers()
    const { provider } = fakeProvider(async function* (req) {
      yield 'start '
      await new Promise<void>((resolve) => req.signal.addEventListener('abort', () => resolve()))
      throw new LlmError('aborted', 'aborted')
    })
    const svc = service(provider, undefined, { timeouts: { idleMs: 3000 } })
    const result = collect(svc.assist(REQ))
    const assertion = expect(result).rejects.toMatchObject({
      kind: 'timeout',
      message: 'The model stopped responding'
    })
    await vi.advanceTimersByTimeAsync(3000)
    await assertion
    vi.useRealTimers()
  })

  it('falls back to the configured vision model when an image is attached', async () => {
    const { provider, calls } = fakeProvider(async function* () {
      yield 'I see a chart.'
    })
    const svc = service(provider, { provider: 'openai', model: 'text-only-model' })
    await collect(svc.assist({ ...REQ, images: [Buffer.from('png')] }))
    expect(calls[0]!.model).toBe(LLM_CONFIG.openai.visionModel)
    expect(calls[0]!.images).toHaveLength(1)
    expect(svc.getUsage()[0]).toMatchObject({
      model: LLM_CONFIG.openai.visionModel,
      visionFallbackFrom: 'text-only-model'
    })

    // Without an image the selected model is used.
    await collect(svc.assist(REQ))
    expect(calls[1]!.model).toBe('text-only-model')
  })

  it('keeps a vision-capable selected model even with an image', async () => {
    const { provider, calls } = fakeProvider(async function* () {
      yield 'ok'
    })
    const svc = service(provider, { provider: 'gemini', model: 'gemini-3.8-flash' })
    await collect(svc.assist({ ...REQ, images: [Buffer.from('png')] }))
    expect(calls[0]!.model).toBe('gemini-3.8-flash')
  })

  it('explains a missing key', async () => {
    await expect(collect(service(null).assist(REQ))).rejects.toThrow(
      'Add your Anthropic API key in Settings > API keys.'
    )
  })

  it('keeps one live stream per lane: lanes don’t cancel each other', async () => {
    const hang = fakeProvider(async function* (req) {
      yield 'x'
      await new Promise<never>((_, reject) => {
        const fail = () => reject(new LlmError('aborted', 'aborted'))
        if (req.signal.aborted)
          fail() // aborted while suspended at the yield
        else req.signal.addEventListener('abort', fail)
      })
    })
    const svc = new LlmService({
      providerFor: () => hang.provider,
      selection: () => ({ provider: 'anthropic', model: 'claude-opus-5-5' }),
      fastSelection: () => ({ provider: 'anthropic', model: 'claude-haiku-5-5' }),
      sleep: async () => {}
    })
    const quality = svc.assist(REQ)[Symbol.asyncIterator]()
    await quality.next()
    const fast1 = svc.assist({ ...REQ, lane: 'fast' })[Symbol.asyncIterator]()
    await fast1.next()
    expect(hang.calls.map((c) => [c.model, c.signal.aborted])).toEqual([
      ['claude-opus-5-5', false],
      ['claude-haiku-5-5', false]
    ])
    const fast2 = svc.assist({ ...REQ, lane: 'fast' })[Symbol.asyncIterator]()
    await fast2.next()
    expect(hang.calls[1]!.signal.aborted).toBe(true) // the older fast stream
    expect(hang.calls[0]!.signal.aborted).toBe(false) // quality untouched
    await expect(fast1.next()).rejects.toMatchObject({ kind: 'aborted' })
    // A caller's own signal cancels just that request.
    const own = new AbortController()
    const mine = svc.assist({ ...REQ, lane: 'fast', signal: own.signal })[Symbol.asyncIterator]()
    await mine.next()
    own.abort()
    await expect(mine.next()).rejects.toMatchObject({ kind: 'aborted' })
    svc.cancel()
    await expect(quality.next()).rejects.toMatchObject({ kind: 'aborted' })
    void fast2.next().catch(() => {})
  })

  it('resetUsage clears the session log', async () => {
    const { provider } = fakeProvider(async function* () {
      yield 'x'
    })
    const svc = service(provider)
    await collect(svc.assist(REQ))
    svc.resetUsage()
    expect(svc.getUsage()).toEqual([])
  })

  describe('complete (quick checks)', () => {
    it('uses the fast model, collects the text and logs it as a classify request', async () => {
      const { provider, calls } = fakeProvider(async function* (req) {
        yield '{"isQuestion":'
        yield ' true}'
        req.onUsage?.({ inputTokens: 80, outputTokens: 6 })
      })
      const svc = service(provider)
      const text = await svc.complete({
        system: 'Classify.',
        messages: REQ.messages,
        maxTokens: 50
      })
      expect(text).toBe('{"isQuestion": true}')
      expect(calls[0]).toMatchObject({
        model: LLM_CONFIG.anthropic.fastModel,
        temperature: 0,
        maxTokens: 50
      })
      expect(svc.getUsage()[0]).toMatchObject({
        purpose: 'classify',
        inputTokens: 80,
        outputTokens: 6,
        status: 'ok'
      })
    })

    it('runs on the fast lane when one is set, and on the answer provider for a given model', async () => {
      const used: string[] = []
      const { provider, calls } = fakeProvider(async function* () {
        yield 'ok'
      })
      const svc = new LlmService({
        providerFor: (id) => {
          used.push(id)
          return provider
        },
        selection: () => ({ provider: 'anthropic', model: 'claude-opus-5-5' }),
        fastSelection: () => ({ provider: 'openai', model: 'fast-lane-model' }),
        sleep: async () => {},
        random: () => 0.5
      })
      await svc.complete({ system: '', messages: REQ.messages, maxTokens: 5 })
      expect(used[0]).toBe('openai')
      expect(calls[0]?.model).toBe('fast-lane-model')
      await svc.complete({ system: '', messages: REQ.messages, maxTokens: 5, model: 'claude-x' })
      expect(used[1]).toBe('anthropic')
      expect(calls[1]?.model).toBe('claude-x')
    })

    it('does not cancel a running answer', async () => {
      const { provider, calls } = fakeProvider(async function* (_req, attempt) {
        if (attempt === 0) {
          yield 'answer '
          yield 'continues'
        } else {
          yield 'check'
        }
      })
      const svc = service(provider)
      const answer = svc.assist(REQ)[Symbol.asyncIterator]()
      expect((await answer.next()).value).toBe('answer ')
      expect(await svc.complete({ system: '', messages: REQ.messages, maxTokens: 10 })).toBe(
        'check'
      )
      expect(calls[0]!.signal.aborted).toBe(false)
      expect((await answer.next()).value).toBe('continues')
    })

    it('times out', async () => {
      vi.useFakeTimers()
      // eslint-disable-next-line require-yield -- never produces anything
      const { provider } = fakeProvider(async function* (req) {
        await new Promise<void>((r) => req.signal.addEventListener('abort', () => r()))
        throw new LlmError('aborted', 'aborted')
      })
      const svc = service(provider)
      const result = svc.complete({
        system: '',
        messages: REQ.messages,
        maxTokens: 10,
        timeoutMs: 2000
      })
      const assertion = expect(result).rejects.toMatchObject({ kind: 'timeout' })
      await vi.advanceTimersByTimeAsync(2000)
      await assertion
      expect(svc.getUsage()[0]).toMatchObject({ purpose: 'classify', status: 'error' })
      vi.useRealTimers()
    })
  })
})
