/**
 * The three LLM providers, each using its official SDK against a local mock HTTP server
 * that streams in that provider's format. Checks the request each SDK actually sends,
 * streamed text, usage, images, auth / rate-limit errors and cancellation.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LlmProvider, LlmStreamRequest, LlmUsage } from '../types'
import { AnthropicProvider } from './anthropic'
import { GeminiProvider } from './gemini'
import { OpenAiProvider } from './openai'

interface Recorded {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: Record<string, unknown>
}

type Handler = (req: Recorded, res: ServerResponse) => void

class MockHttp {
  private server!: Server
  requests: Recorded[] = []
  handler: Handler = (_r, res) => res.end()

  async start(): Promise<void> {
    this.requests = []
    this.server = createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const rec: Recorded = {
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
        }
        this.requests.push(rec)
        this.handler(rec, res)
      })
    })
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
  }

  get base(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }
}

function sse(res: ServerResponse, events: { event?: string; data: object }[], delayMs = 0): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  let i = 0
  const next = () => {
    const e = events[i++]
    if (!e) return res.end()
    res.write(`${e.event ? `event: ${e.event}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`)
    if (delayMs) setTimeout(next, delayMs)
    else next()
  }
  next()
}

function jsonError(
  res: ServerResponse,
  status: number,
  body: object,
  headers: Record<string, string> = {}
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

async function run(provider: LlmProvider, req: Partial<LlmStreamRequest> = {}) {
  let text = ''
  let usage: LlmUsage | null = null
  const controller = new AbortController()
  for await (const chunk of provider.stream({
    system: 'You are concise.',
    messages: [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'user', content: 'What is in the picture?' }
    ],
    model: 'm',
    temperature: 0.4,
    maxTokens: 300,
    signal: controller.signal,
    onUsage: (u) => (usage = u),
    ...req
  })) {
    text += chunk
  }
  return { text, usage }
}

// --- Anthropic ---------------------------------------------------------------------------

const anthropicStream = (texts: string[], stop = 'end_turn') => [
  {
    event: 'message_start',
    data: {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 25, output_tokens: 1 }
      }
    }
  },
  {
    event: 'content_block_start',
    data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
  },
  ...texts.map((text) => ({
    event: 'content_block_delta',
    data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }
  })),
  { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
  {
    event: 'message_delta',
    data: {
      type: 'message_delta',
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { output_tokens: 12 }
    }
  },
  { event: 'message_stop', data: { type: 'message_stop' } }
]

describe('AnthropicProvider (official SDK, mock server)', () => {
  const server = new MockHttp()
  beforeEach(() => server.start())
  afterEach(() => server.stop())
  const provider = () => new AnthropicProvider('sk-ant-test', { baseURL: server.base })

  it('streams text, reports usage, and sends the documented request', async () => {
    server.handler = (_r, res) => sse(res, anthropicStream(['Hello', ', world']))
    const { text, usage } = await run(provider(), { model: 'claude-opus-5-5', images: [PNG] })
    expect(text).toBe('Hello, world')
    expect(usage).toEqual({ inputTokens: 25, outputTokens: 12, cachedInputTokens: 0 })

    const req = server.requests[0]!
    expect(req.url).toMatch(/^\/v1\/messages/)
    expect(req.headers.authorization).toBe('Bearer sk-ant-test') // SDK 1.x sends the key as a Bearer token
    expect(req.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
    expect(req.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 300,
      system: 'You are concise.',
      stream: true,
      fallbacks: 'default',
      output_config: { effort: 'low' }
    })
    expect(req.body).not.toHaveProperty('temperature') // rejected by current Claude models
    const messages = req.body['messages'] as { role: string; content: unknown }[]
    expect(messages).toHaveLength(3)
    expect(messages[2]!.content).toEqual([
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') }
      },
      { type: 'text', text: 'What is in the picture?' }
    ])
  })

  it('caches the session prefix: its own system block with cache_control, then the rest', async () => {
    const stream = anthropicStream(['ok'])
    const start = stream[0]!.data as { message: { usage: Record<string, number> } }
    start.message.usage = {
      input_tokens: 40,
      output_tokens: 1,
      cache_read_input_tokens: 4000,
      cache_creation_input_tokens: 0
    }
    server.handler = (_r, res) => sse(res, stream)
    const { usage } = await run(provider(), {
      model: 'claude-opus-5-5',
      systemPrefix: 'Stable session prefix.',
      system: 'Per-request rules.'
    })
    expect(server.requests[0]!.body['system']).toEqual([
      { type: 'text', text: 'Stable session prefix.', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Per-request rules.' }
    ])
    // input_tokens excludes cache reads: they're added back, and reported separately.
    expect(usage).toEqual({ inputTokens: 4040, outputTokens: 12, cachedInputTokens: 4000 })
  })

  it('reuses one keep-alive connection for consecutive requests (shared agent)', async () => {
    const ports: number[] = []
    server.handler = (_r, res) => {
      ports.push(res.socket?.remotePort ?? -1)
      sse(res, anthropicStream(['ok']))
    }
    // Requests seconds apart (like answers) find the previous socket idle and reuse it. (One
    // fired in the same tick as the last response opens a second socket, also kept alive.)
    await run(provider(), { model: 'claude-opus-5-5' })
    await new Promise((r) => setTimeout(r, 20))
    await run(provider(), { model: 'claude-opus-5-5' }) // a new client, the same agent
    await new Promise((r) => setTimeout(r, 20))
    await run(provider(), { model: 'claude-opus-5-5' })
    expect(ports).toHaveLength(3)
    expect(new Set(ports).size).toBe(1)
  })

  it('warm(): a 1-token request, timed to its first token', async () => {
    server.handler = (_r, res) => sse(res, anthropicStream(['O']))
    const ms = await provider().warm('claude-haiku-5-5')
    expect(ms).toBeGreaterThanOrEqual(0)
    expect(server.requests[0]!.body).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 1,
      system: 'Reply with OK.'
    })
  })

  it('omits the refusal fallback for models without it (Haiku)', async () => {
    server.handler = (_r, res) => sse(res, anthropicStream(['ok']))
    await run(provider(), { model: 'claude-haiku-5-5' })
    expect(server.requests[0]!.body).not.toHaveProperty('fallbacks')
  })

  it('reports a refusal', async () => {
    server.handler = (_r, res) => sse(res, anthropicStream([''], 'refusal'))
    await expect(run(provider(), { model: 'claude-opus-5-5' })).rejects.toMatchObject({
      kind: 'refused'
    })
  })

  it('maps 401 to an auth error and 429 to rate_limit with Retry-After', async () => {
    server.handler = (_r, res) =>
      jsonError(res, 401, {
        type: 'error',
        error: { type: 'authentication_error', message: 'invalid x-api-key' }
      })
    await expect(run(provider())).rejects.toMatchObject({ kind: 'auth', status: 401 })

    server.handler = (_r, res) =>
      jsonError(
        res,
        429,
        { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } },
        { 'retry-after': '12' }
      )
    await expect(run(provider())).rejects.toMatchObject({
      kind: 'rate_limit',
      retryAfterMs: 12_000
    })
    expect(server.requests).toHaveLength(2) // SDK retries are off: one request each
  })

  it('lists models', async () => {
    server.handler = (_r, res) =>
      jsonError(res, 200, {
        data: [
          { id: 'claude-opus-5-5', type: 'model' },
          { id: 'claude-haiku-5-5', type: 'model' }
        ],
        has_more: false,
        first_id: 'a',
        last_id: 'b'
      })
    expect(await provider().listModels()).toEqual(['claude-opus-5-5', 'claude-haiku-5-5'])
  })
})

// --- OpenAI ------------------------------------------------------------------------------

describe('OpenAiProvider (official SDK, mock server)', () => {
  const server = new MockHttp()
  beforeEach(() => server.start())
  afterEach(() => server.stop())
  const provider = () => new OpenAiProvider('sk-test', { baseURL: `${server.base}/v1` })

  it('streams Responses API deltas, reports usage, and sends the documented request', async () => {
    server.handler = (_r, res) =>
      sse(res, [
        {
          event: 'response.created',
          data: { type: 'response.created', sequence_number: 0, response: { id: 'resp_1' } }
        },
        {
          event: 'response.output_text.delta',
          data: {
            type: 'response.output_text.delta',
            item_id: 'm',
            output_index: 0,
            content_index: 0,
            delta: 'Hi',
            sequence_number: 1
          }
        },
        {
          event: 'response.output_text.delta',
          data: {
            type: 'response.output_text.delta',
            item_id: 'm',
            output_index: 0,
            content_index: 0,
            delta: ' there',
            sequence_number: 2
          }
        },
        {
          event: 'response.completed',
          data: {
            type: 'response.completed',
            sequence_number: 3,
            response: {
              id: 'resp_1',
              usage: { input_tokens: 30, output_tokens: 4, total_tokens: 34 }
            }
          }
        }
      ])
    const { text, usage } = await run(provider(), { model: 'gpt-6.2-sol', images: [PNG] })
    expect(text).toBe('Hi there')
    expect(usage).toEqual({ inputTokens: 30, outputTokens: 4, cachedInputTokens: 0 })

    const req = server.requests[0]!
    expect(req.url).toBe('/v1/responses')
    expect(req.headers.authorization).toBe('Bearer sk-test')
    expect(req.body).toMatchObject({
      model: 'gpt-6.2-sol',
      instructions: 'You are concise.',
      max_output_tokens: 300,
      stream: true,
      reasoning: { effort: 'low' }
    })
    expect(req.body).not.toHaveProperty('temperature')
    const input = req.body['input'] as { role: string; content: unknown }[]
    expect(input[1]).toEqual({ role: 'assistant', content: 'Earlier answer' })
    expect(input[2]!.content).toEqual([
      {
        type: 'input_image',
        image_url: `data:image/png;base64,${PNG.toString('base64')}`,
        detail: 'auto'
      },
      { type: 'input_text', text: 'What is in the picture?' }
    ])
  })

  it('keeps the prefix first, routes by prompt_cache_key, reports cached tokens', async () => {
    server.handler = (_r, res) =>
      sse(res, [
        {
          event: 'response.completed',
          data: {
            type: 'response.completed',
            sequence_number: 0,
            response: {
              id: 'r',
              usage: {
                input_tokens: 3000,
                output_tokens: 2,
                total_tokens: 3002,
                input_tokens_details: { cached_tokens: 2048 }
              }
            }
          }
        }
      ])
    const { usage } = await run(provider(), {
      model: 'gpt-6.2-sol',
      systemPrefix: 'Stable session prefix.',
      system: 'Per-request rules.',
      cacheKey: 'cp-abc',
      maxTokens: 1
    })
    expect(server.requests[0]!.body).toMatchObject({
      instructions: 'Stable session prefix.\n\nPer-request rules.',
      prompt_cache_key: 'cp-abc',
      max_output_tokens: 16 // the Responses API minimum
    })
    expect(usage).toEqual({ inputTokens: 3000, outputTokens: 2, cachedInputTokens: 2048 })
  })

  it('maps 401 to auth without echoing the provider text', async () => {
    server.handler = (_r, res) =>
      jsonError(res, 401, {
        error: {
          message: 'Incorrect API key provided: sk-test***',
          type: 'invalid_request_error',
          code: 'invalid_api_key'
        }
      })
    const error = await run(provider()).catch((e: unknown) => e)
    expect(error).toMatchObject({ kind: 'auth' })
    expect((error as Error).message).not.toContain('sk-test')
  })

  it('maps 503 to a retryable server error', async () => {
    server.handler = (_r, res) => jsonError(res, 503, { error: { message: 'overloaded' } })
    await expect(run(provider())).rejects.toMatchObject({ kind: 'server', status: 503 })
  })

  it('cancels a stream mid-answer', async () => {
    server.handler = (_r, res) =>
      sse(
        res,
        Array.from({ length: 50 }, (_, i) => ({
          event: 'response.output_text.delta',
          data: { type: 'response.output_text.delta', delta: `w${i} `, sequence_number: i }
        })),
        20
      )
    const controller = new AbortController()
    let received = 0
    const iterate = (async () => {
      for await (const chunk of provider().stream({
        system: '',
        messages: [{ role: 'user', content: 'go' }],
        model: 'gpt-6.2-sol',
        temperature: 0,
        maxTokens: 10,
        signal: controller.signal
      })) {
        if (chunk) received++
        if (received === 3) controller.abort()
      }
    })()
    await expect(iterate).rejects.toMatchObject({ kind: 'aborted' })
    expect(received).toBe(3)
  })
})

// --- Gemini ------------------------------------------------------------------------------

describe('GeminiProvider (official SDK, mock server)', () => {
  const server = new MockHttp()
  beforeEach(() => server.start())
  afterEach(() => server.stop())
  const provider = () => new GeminiProvider('AIza-test', { baseURL: server.base })

  it('streams text, reports usage, and sends the documented request', async () => {
    server.handler = (_r, res) =>
      sse(res, [
        { data: { candidates: [{ content: { role: 'model', parts: [{ text: 'Bon' }] } }] } },
        {
          data: {
            candidates: [{ content: { role: 'model', parts: [{ text: 'jour' }] } }],
            usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 2, thoughtsTokenCount: 5 }
          }
        }
      ])
    const { text, usage } = await run(provider(), { model: 'gemini-3.8-flash', images: [PNG] })
    expect(text).toBe('Bonjour')
    expect(usage).toEqual({ inputTokens: 18, outputTokens: 7, cachedInputTokens: 0 }) // thinking tokens are billed output

    const req = server.requests[0]!
    expect(req.url).toMatch(/models\/gemini-3\.8-flash:streamGenerateContent/)
    expect(req.headers['x-goog-api-key']).toBe('AIza-test')
    const contents = req.body['contents'] as { role: string; parts: Record<string, unknown>[] }[]
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user'])
    expect(contents[2]!.parts).toEqual([
      { inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } },
      { text: 'What is in the picture?' }
    ])
    const config = (req.body['generationConfig'] ?? {}) as Record<string, unknown>
    expect(config['maxOutputTokens']).toBe(300)
    expect(config).not.toHaveProperty('temperature') // ignored by Gemini 3.6+ / 4
    expect(config['thinkingConfig']).toEqual({ thinkingLevel: 'LOW' })
    expect(JSON.stringify(req.body['systemInstruction'])).toContain('You are concise.')
  })

  it('keeps the session prefix first in the system instruction', async () => {
    server.handler = (_r, res) =>
      sse(res, [
        { data: { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] } }
      ])
    await run(provider(), {
      model: 'gemini-3.5-pro',
      systemPrefix: 'Stable session prefix.',
      system: 'Per-request rules.'
    })
    expect(JSON.stringify(server.requests[0]!.body['systemInstruction'])).toContain(
      'Stable session prefix.\\n\\nPer-request rules.'
    )
  })

  it('sends temperature to models that accept it (3.5 Flash-Lite)', async () => {
    server.handler = (_r, res) =>
      sse(res, [{ data: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } }])
    await run(provider(), { model: 'gemini-3.5-flash-lite' })
    expect(
      (server.requests[0]!.body['generationConfig'] as Record<string, unknown>)['temperature']
    ).toBe(0.4)
  })

  it('maps an invalid key to auth and 429 to rate_limit', async () => {
    server.handler = (_r, res) =>
      jsonError(res, 400, {
        error: {
          code: 400,
          message: 'API key not valid. Please pass a valid API key.',
          status: 'INVALID_ARGUMENT',
          details: [{ reason: 'API_KEY_INVALID' }]
        }
      })
    await expect(run(provider(), { model: 'gemini-3.8-flash' })).rejects.toMatchObject({
      kind: 'auth'
    })

    server.handler = (_r, res) =>
      jsonError(res, 429, {
        error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' }
      })
    await expect(run(provider(), { model: 'gemini-3.8-flash' })).rejects.toMatchObject({
      kind: 'rate_limit',
      status: 429
    })
    expect(server.requests).toHaveLength(2) // SDK retries are off
  })
})

// --- PDF documents -----------------------------------------------------------------------

describe('PDF documents (each provider’s own format)', () => {
  const server = new MockHttp()
  beforeEach(() => server.start())
  afterEach(() => server.stop())
  const PDF = Buffer.from('%PDF-1.7 test')
  const documents = [{ name: 'spec.pdf', data: PDF }]
  const lastContent = (body: Record<string, unknown>, key: string) => {
    const list = body[key] as { content?: unknown; parts?: unknown }[]
    const last = list[list.length - 1]!
    return (last.content ?? last.parts) as Record<string, unknown>[]
  }

  it('Anthropic: a base64 document block before the text', async () => {
    server.handler = (_r, res) => sse(res, anthropicStream(['ok']))
    await run(new AnthropicProvider('k', { baseURL: server.base }), {
      model: 'claude-opus-5-5',
      documents
    })
    expect(lastContent(server.requests[0]!.body, 'messages')[0]).toEqual({
      type: 'document',
      title: 'spec.pdf',
      source: { type: 'base64', media_type: 'application/pdf', data: PDF.toString('base64') }
    })
  })

  it('OpenAI: an input_file part with a data URL', async () => {
    server.handler = (_r, res) =>
      sse(res, [
        {
          event: 'response.output_text.delta',
          data: { type: 'response.output_text.delta', delta: 'ok', sequence_number: 0 }
        }
      ])
    await run(new OpenAiProvider('k', { baseURL: `${server.base}/v1` }), {
      model: 'gpt-6.2-sol',
      documents
    })
    expect(lastContent(server.requests[0]!.body, 'input')[0]).toEqual({
      type: 'input_file',
      filename: 'spec.pdf',
      file_data: `data:application/pdf;base64,${PDF.toString('base64')}`
    })
  })

  it('Gemini: inline PDF data', async () => {
    server.handler = (_r, res) =>
      sse(res, [{ data: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } }])
    await run(new GeminiProvider('k', { baseURL: server.base }), {
      model: 'gemini-3.8-flash',
      documents
    })
    expect(lastContent(server.requests[0]!.body, 'contents')[0]).toEqual({
      inlineData: { mimeType: 'application/pdf', data: PDF.toString('base64') }
    })
  })
})
