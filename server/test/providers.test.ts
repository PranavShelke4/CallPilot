import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import {
  cleanSources,
  createProviders,
  parsePerplexity,
  useKeepAliveAgent
} from '../src/providers.js'

let server: Server | null = null
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = null
})

/** A local stand-in for a provider: records requests and TCP connections. */
async function fakeUpstream(reply: (req: IncomingMessage, body: string) => unknown) {
  const seen: { method: string; url: string; body: string }[] = []
  let connections = 0
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => (body += c.toString()))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', body })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(reply(req, body)))
    })
  })
  server.on('connection', () => connections++)
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url, seen, connections: () => connections }
}

describe('search results', () => {
  it('keeps unique http(s) sources, named by title or host', () => {
    expect(
      cleanSources(
        [
          { title: 'A', url: 'https://a.com/x' },
          { title: 'dup', url: 'https://a.com/x' },
          { url: 'javascript:alert(1)' },
          { title: '', url: 'https://news.example.org/y' },
          { title: 'C', url: 'https://c.com' }
        ],
        2
      )
    ).toEqual([
      { title: 'A', url: 'https://a.com/x' },
      { title: 'news.example.org', url: 'https://news.example.org/y' }
    ])
  })

  it('reads Perplexity replies in either shape', () => {
    expect(
      parsePerplexity(
        {
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: 'Acme raised $40M.',
                  annotations: [
                    { type: 'url_citation', title: 'TechNews', url: 'https://t.news/a' }
                  ]
                }
              ]
            }
          ],
          usage: { input_tokens: 30, output_tokens: 12 }
        },
        5
      )
    ).toEqual({
      answer: 'Acme raised $40M.',
      sources: [{ title: 'TechNews', url: 'https://t.news/a' }],
      tokens: 42
    })
    expect(
      parsePerplexity({ output_text: ' Yes. ', citations: ['https://x.org/1'] }, 5)
    ).toMatchObject({ answer: 'Yes.', sources: [{ title: 'x.org', url: 'https://x.org/1' }] })
    expect(parsePerplexity(null, 5)).toEqual({ answer: '', sources: [], tokens: 0 })
  })
})

describe('providers against a local upstream', () => {
  it('OpenAI search: web_search tool, answer and url citations', async () => {
    const up = await fakeUpstream(() => ({
      id: 'resp_1',
      object: 'response',
      status: 'completed',
      output: [
        { type: 'web_search_call', id: 'ws_1', status: 'completed' },
        {
          type: 'message',
          id: 'msg_1',
          role: 'assistant',
          status: 'completed',
          content: [
            {
              type: 'output_text',
              text: 'Acme was founded in 2019.',
              annotations: [
                {
                  type: 'url_citation',
                  title: 'Acme',
                  url: 'https://acme.com/about',
                  start_index: 0,
                  end_index: 4
                }
              ]
            }
          ]
        }
      ],
      usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 }
    }))
    const providers = createProviders(
      loadConfig({ NODE_ENV: 'test', OPENAI_API_KEY: 'sk-test', OPENAI_BASE_URL: `${up.url}/v1` })
    )
    const result = await providers.search!(
      'openai',
      'When was Acme founded?',
      5,
      new AbortController().signal
    )
    expect(result).toEqual({
      provider: 'openai',
      model: 'gpt-6.1-terra',
      answer: 'Acme was founded in 2019.',
      sources: [{ title: 'Acme', url: 'https://acme.com/about' }],
      tokens: 120
    })
    const sent = JSON.parse(up.seen[0]!.body) as Record<string, unknown>
    expect(up.seen[0]!.url).toBe('/v1/responses')
    expect(sent['tools']).toEqual([{ type: 'web_search' }])
  })

  it('Perplexity search goes to the Agent API with the server key', async () => {
    const up = await fakeUpstream(() => ({
      output_text: 'Answer',
      search_results: [{ title: 'S', url: 'https://s.io' }]
    }))
    const providers = createProviders(
      loadConfig({ NODE_ENV: 'test', PERPLEXITY_API_KEY: 'pplx-test', PERPLEXITY_BASE_URL: up.url })
    )
    const result = await providers.search!('perplexity', 'q', 5, new AbortController().signal)
    expect(result.sources).toEqual([{ title: 'S', url: 'https://s.io' }])
    expect(up.seen[0]!.url).toBe('/v1/agent')
    expect(JSON.parse(up.seen[0]!.body)).toMatchObject({ model: 'perplexity/sonar', input: 'q' })
  })

  it('reuses one client and one open connection across requests', async () => {
    useKeepAliveAgent() // as src/index.ts does
    const up = await fakeUpstream(() => ({
      object: 'list',
      data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
      model: 'text-embedding-3-small',
      usage: { prompt_tokens: 1, total_tokens: 1 }
    }))
    const providers = createProviders(
      loadConfig({ NODE_ENV: 'test', OPENAI_API_KEY: 'sk-test', OPENAI_BASE_URL: `${up.url}/v1` })
    )
    for (let i = 0; i < 3; i++) {
      await providers.embed('openai', 'text-embedding-3-small', ['hi'], 'query')
      // The socket goes back to the pool a tick after the reply is read; a request sent in
      // that same tick would open a second one.
      await new Promise((r) => setImmediate(r))
    }
    expect(up.seen).toHaveLength(3)
    expect(up.connections()).toBe(1)
  })

  it('warm() opens a connection to each configured provider host, without keys', async () => {
    const up = await fakeUpstream(() => ({}))
    const providers = createProviders(
      loadConfig({ NODE_ENV: 'test', ANTHROPIC_API_KEY: 'sk-ant', ANTHROPIC_BASE_URL: up.url })
    )
    expect(await providers.warm!()).toEqual([up.url])
    expect(up.seen).toEqual([{ method: 'HEAD', url: '/', body: '' }])
  })
})
