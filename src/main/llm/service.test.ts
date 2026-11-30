import { describe, expect, it, vi } from 'vitest'
import { LLM_CONFIG } from '@shared/llmModels'
import { LlmService, MAX_RETRIES, type Selection } from './service'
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
    supportsVision: vision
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

  it('retries 429 / 5xx before the first token, honouring Retry-After', async () => {
    const sleep = vi.fn((ms: number) => Promise.resolve(void ms))
    const { provider, calls } = fakeProvider(async function* (_req, attempt) {
      if (attempt === 0) throw new LlmError('rate_limit', 'Too many requests', 429, 7000)
      if (attempt === 1) throw new LlmError('server', 'Overloaded', 529)
      yield 'ok'
    })
    const svc = service(provider, undefined, { sleep })
    expect(await collect(svc.assist(REQ))).toBe('ok')
    expect(calls).toHaveLength(3)
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([7000, 1000]) // Retry-After, then 500*2^1
    expect(svc.getUsage()[0]).toMatchObject({ status: 'ok', retries: 2 })
  })

  it(`gives up after ${MAX_RETRIES} retries`, async () => {
    // eslint-disable-next-line require-yield -- fails before producing anything
    const { provider, calls } = fakeProvider(async function* () {
      throw new LlmError('server', 'Down', 503)
    })
    const svc = service(provider)
    await expect(collect(svc.assist(REQ))).rejects.toMatchObject({ kind: 'server' })
    expect(calls).toHaveLength(MAX_RETRIES + 1)
    expect(svc.getUsage()[0]).toMatchObject({ status: 'error', retries: MAX_RETRIES })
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

  it('times out when no first token arrives, then retries', async () => {
    vi.useFakeTimers()
    const { provider, calls } = fakeProvider(async function* (req, attempt) {
      if (attempt === 0) {
        await new Promise<void>((resolve) => req.signal.addEventListener('abort', () => resolve()))
        throw new LlmError('aborted', 'aborted')
      }
      yield 'late but fine'
    })
    const svc = service(provider, undefined, { timeouts: { firstTokenMs: 5000 } })
    const result = collect(svc.assist(REQ))
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toBe('late but fine')
    expect(calls).toHaveLength(2)
    vi.useRealTimers()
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
