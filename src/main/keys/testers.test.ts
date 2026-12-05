import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it, vi } from 'vitest'
import { testApiKey, type TesterDeps } from './testers'

const KEY = 'sk-test-0123456789abcdef-wxyz'

function response(status: number, body = ''): Response {
  return new Response(body, { status })
}

function deps(overrides: Partial<TesterDeps> = {}): TesterDeps {
  return {
    fetch: vi.fn(async () => response(200, '{}')),
    createAnthropic: vi.fn(() => ({ models: { list: vi.fn(async () => ({ data: [] })) } })),
    ...overrides
  }
}

describe('testApiKey: HTTP providers', () => {
  it.each([
    ['openai', 'https://api.openai.com/v1/models', { Authorization: `Bearer ${KEY}` }],
    [
      'gemini',
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      { 'x-goog-api-key': KEY }
    ],
    ['deepgram', 'https://api.deepgram.com/v1/projects', { Authorization: `Token ${KEY}` }],
    ['groq', 'https://api.groq.com/openai/v1/models', { Authorization: `Bearer ${KEY}` }],
    ['cerebras', 'https://api.cerebras.ai/v1/models', { Authorization: `Bearer ${KEY}` }]
  ] as const)('%s calls its list endpoint with the key', async (provider, url, headers) => {
    const d = deps()
    await expect(testApiKey(provider, KEY, d)).resolves.toEqual({ ok: true, message: 'Key works.' })
    expect(d.fetch).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ method: 'GET', headers, signal: expect.any(AbortSignal) })
    )
  })

  it.each([
    [401, false, /Invalid API key/],
    [403, false, /no permission/],
    [429, true, /rate limited/],
    [503, false, /having problems/],
    [418, false, /HTTP 418/]
  ])('maps HTTP %i', async (status, ok, message) => {
    const d = deps({ fetch: vi.fn(async () => response(status)) })
    const result = await testApiKey('openai', KEY, d)
    expect(result.ok).toBe(ok)
    expect(result.message).toMatch(message)
  })

  it('treats Gemini 400 API_KEY_INVALID as an invalid key', async () => {
    const body = JSON.stringify({ error: { code: 400, details: [{ reason: 'API_KEY_INVALID' }] } })
    const d = deps({ fetch: vi.fn(async () => response(400, body)) })
    await expect(testApiKey('gemini', KEY, d)).resolves.toEqual({
      ok: false,
      message: 'Invalid API key.'
    })
  })

  it('reports network failures without leaking details', async () => {
    const d = deps({ fetch: vi.fn(async () => Promise.reject(new Error(`ECONNRESET ${KEY}`))) })
    const result = await testApiKey('deepgram', KEY, d)
    expect(result).toEqual({
      ok: false,
      message: "Couldn't reach Deepgram. Check your internet connection."
    })
  })

  it('never passes the provider error body through (it may echo the key)', async () => {
    const body = `Incorrect API key provided: ${KEY}`
    const d = deps({ fetch: vi.fn(async () => response(401, body)) })
    expect((await testApiKey('openai', KEY, d)).message).not.toContain(KEY)
  })
})

describe('testApiKey: Anthropic (SDK)', () => {
  const failingWith = (error: unknown) =>
    deps({
      createAnthropic: vi.fn(() => ({ models: { list: vi.fn(async () => Promise.reject(error)) } }))
    })

  it('lists models with the key, no retries, and no auth-token fallback', async () => {
    const list = vi.fn(async () => ({ data: [] }))
    const d = deps({ createAnthropic: vi.fn(() => ({ models: { list } })) })

    await expect(testApiKey('anthropic', KEY, d)).resolves.toEqual({
      ok: true,
      message: 'Key works.'
    })
    expect(d.createAnthropic).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: KEY, authToken: null, maxRetries: 0 })
    )
    expect(list).toHaveBeenCalledWith({ limit: 1 })
  })

  it.each([
    [401, false, /Invalid API key/],
    [403, false, /no permission/],
    [429, true, /rate limited/],
    [529, false, /having problems/]
  ])('maps SDK error for HTTP %i', async (status, ok, message) => {
    const error = Anthropic.APIError.generate(
      status,
      { type: 'error', error: { type: 'some_error', message: `bad key ${KEY}` } },
      undefined,
      new Headers()
    )
    const result = await testApiKey('anthropic', KEY, failingWith(error))
    expect(result.ok).toBe(ok)
    expect(result.message).toMatch(message)
    expect(result.message).not.toContain(KEY)
  })

  it('maps connection errors', async () => {
    const error = new Anthropic.APIConnectionError({ message: 'socket hang up' })
    await expect(testApiKey('anthropic', KEY, failingWith(error))).resolves.toEqual({
      ok: false,
      message: "Couldn't reach Anthropic. Check your internet connection."
    })
  })
})

describe('testApiKey: Perplexity', () => {
  it('sends one 1-token request to the Agent API', async () => {
    const d = deps()
    await expect(testApiKey('perplexity', KEY, d)).resolves.toMatchObject({ ok: true })
    const [url, init] = (d.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.perplexity.ai/v1/agent')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toMatchObject({ max_output_tokens: 1 })
  })

  it.each([
    [400, true],
    [422, true],
    [401, false]
  ])('HTTP %i -> ok %s (a refused body still proves the key)', async (status, ok) => {
    const d = deps({ fetch: vi.fn(async () => response(status)) })
    expect((await testApiKey('perplexity', KEY, d)).ok).toBe(ok)
  })
})

describe('HubSpot token', () => {
  it('reads one contact with the bearer token', async () => {
    const d = deps()
    await expect(testApiKey('hubspot', KEY, d)).resolves.toEqual({
      ok: true,
      message: 'Key works.'
    })
    expect(d.fetch).toHaveBeenCalledWith(
      'https://api.hubapi.com/crm/v3/objects/contacts?limit=1',
      expect.objectContaining({ headers: { Authorization: `Bearer ${KEY}` } })
    )
  })

  it('403 names the missing scope; 401 is an invalid token', async () => {
    const scope = deps({ fetch: vi.fn(async () => response(403)) })
    expect((await testApiKey('hubspot', KEY, scope)).message).toContain('crm.objects.contacts.read')
    const bad = deps({ fetch: vi.fn(async () => response(401)) })
    expect((await testApiKey('hubspot', KEY, bad)).ok).toBe(false)
  })
})
