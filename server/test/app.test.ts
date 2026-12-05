import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { buildApp } from '../src/app.js'
import { createBilling } from '../src/billing.js'
import { loadConfig } from '../src/config.js'
import { CREDITS_HEADER, type AuthTokens, type Credits } from '../src/contract.js'
import type { Providers } from '../src/providers.js'
import { MemoryStore } from '../src/store.js'

const config = loadConfig({
  NODE_ENV: 'test',
  DEV_AUTH: '1',
  PUBLIC_URL: 'http://localhost:8787',
  STRIPE_SECRET_KEY: 'sk_test_fake',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
  RAZORPAY_KEY_ID: 'rzp_test_id',
  RAZORPAY_KEY_SECRET: 'rzp_secret',
  RAZORPAY_WEBHOOK_SECRET: 'rzp_webhook_secret',
  RAZORPAY_PLAN_MONTHLY: 'plan_monthly',
  RATE_LIMIT_USER: '40'
})

const fakeProviders = (): Providers & { calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    async *streamLlm(body) {
      calls.push(`llm:${body.provider}:${body.model}`)
      yield { text: 'Hello ' }
      yield { text: 'there' }
      yield { usage: { inputTokens: 120, outputTokens: 30 } }
    },
    async embed(_p, _m, texts) {
      return texts.map((_, i) => Float32Array.from([i, 0.5, -1]))
    },
    async sttToken(provider) {
      return provider === 'deepgram'
        ? {
            kind: 'token',
            provider,
            token: 'dg-temp',
            auth: 'bearer',
            expiresAt: '2026-12-01T00:01:00Z'
          }
        : null
    },
    sttKey: (provider) => `server-key-${provider}`,
    async search(provider, query, maxSources) {
      calls.push(`search:${provider}:${query}`)
      return {
        provider,
        model: provider === 'gemini' ? 'gemini-3.8-flash' : 'gpt-6.1-terra',
        answer: 'Acme raised $40M in 2026.',
        sources: [
          { title: 'TechNews', url: 'https://t.news/acme' },
          { title: 'Acme blog', url: 'https://acme.com/blog' }
        ].slice(0, maxSources),
        tokens: 900
      }
    }
  }
}

let store: MemoryStore
let providers: ReturnType<typeof fakeProviders>
let app: Awaited<ReturnType<typeof buildApp>>
let clock: Date

beforeEach(async () => {
  store = new MemoryStore()
  clock = new Date('2026-12-01T10:00:00Z')
  store.now = () => clock
  providers = fakeProviders()
  app = await buildApp({ config, store, providers, now: () => clock })
})
afterEach(async () => {
  await app.close()
})

async function signIn(email = 'pat@example.com'): Promise<AuthTokens> {
  const dev = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email } })
  const tokens = dev.json<AuthTokens>()
  // Browser page -> one-time code -> deep link -> app exchanges it.
  const handoff = await app.inject({
    method: 'POST',
    url: '/auth/handoff',
    payload: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt
    }
  })
  const { code, deepLink } = handoff.json<{ code: string; deepLink: string }>()
  expect(deepLink).toBe(`callpilot://auth?token=${encodeURIComponent(code)}`)
  const exchange = await app.inject({ method: 'POST', url: '/auth/exchange', payload: { code } })
  expect(exchange.statusCode).toBe(200)
  return exchange.json<AuthTokens>()
}

const auth = (t: AuthTokens) => ({ authorization: `Bearer ${t.accessToken}` })
const creditsOf = (res: { headers: Record<string, unknown> }) =>
  JSON.parse(String(res.headers[CREDITS_HEADER])) as Credits

describe('auth', () => {
  it('hands the browser login to the app with a one-time code', async () => {
    const tokens = await signIn()
    expect(tokens.user.email).toBe('pat@example.com')
    const again = await app.inject({
      method: 'POST',
      url: '/auth/handoff',
      payload: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt
      }
    })
    const { code } = again.json<{ code: string }>()
    expect(
      (await app.inject({ method: 'POST', url: '/auth/exchange', payload: { code } })).statusCode
    ).toBe(200)
    expect(
      (await app.inject({ method: 'POST', url: '/auth/exchange', payload: { code } })).statusCode
    ).toBe(401) // single use
  })

  it('refuses requests without a valid token and refreshes sessions', async () => {
    expect((await app.inject({ method: 'GET', url: '/account' })).statusCode).toBe(401)
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/account',
          headers: { authorization: 'Bearer nope' }
        })
      ).statusCode
    ).toBe(401)
    const tokens = await signIn()
    const refreshed = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: tokens.refreshToken }
    })
    expect(refreshed.json<AuthTokens>().user.id).toBe(tokens.user.id)
  })

  it('serves the sign-in page with a strict CSP', async () => {
    const page = await app.inject({ method: 'GET', url: '/auth/login' })
    expect(page.body).toContain('Sign in to CallPilot')
    expect(page.headers['content-security-policy']).toContain("default-src 'none'")
  })
})

describe('account, sessions and metering', () => {
  it('new accounts start on the free trial; every response carries the credits', async () => {
    const tokens = await signIn()
    const res = await app.inject({ method: 'GET', url: '/account', headers: auth(tokens) })
    expect(res.json().credits).toMatchObject({ plan: 'trial', trialSessionsLeft: 5, credits: 0 })
    expect(creditsOf(res).trialSessionsLeft).toBe(5)
    expect(res.json().prices.map((p: { product: string }) => p.product)).toEqual([
      'monthly',
      'yearly',
      'credits'
    ])
  })

  it('meters listening minutes, warns via minutesLeft, and ends the trial block', async () => {
    const tokens = await signIn()
    const start = await app.inject({
      method: 'POST',
      url: '/usage/session/start',
      headers: auth(tokens)
    })
    const { sessionId, credits } = start.json()
    expect(credits.session).toMatchObject({ source: 'trial', minutesLeft: 10 })
    clock = new Date(clock.getTime() + 6 * 60_000) // the app was away: only 2 minutes are charged
    let beat = await app.inject({
      method: 'POST',
      url: '/usage/heartbeat',
      headers: auth(tokens),
      payload: { sessionId }
    })
    expect(beat.json()).toMatchObject({
      status: 'active',
      credits: { session: { minutesLeft: 4 } }
    })
    clock = new Date(clock.getTime() + 5 * 60_000)
    beat = await app.inject({
      method: 'POST',
      url: '/usage/heartbeat',
      headers: auth(tokens),
      payload: { sessionId }
    })
    expect(beat.json()).toMatchObject({
      status: 'expired',
      credits: { session: null, trialSessionsLeft: 4 }
    })
    const usage = await app.inject({ method: 'GET', url: '/account', headers: auth(tokens) })
    expect(usage.json().usage[0].audioMinutes).toBe(4)
  })

  it('refuses to start a session without credits (402)', async () => {
    const tokens = await signIn()
    await store.updateAccount(tokens.user.id, '', (a) => ({ ...a, trialSessionsUsed: 5 }))
    const res = await app.inject({
      method: 'POST',
      url: '/usage/session/start',
      headers: auth(tokens)
    })
    expect(res.statusCode).toBe(402)
    expect(creditsOf(res).trialSessionsLeft).toBe(0)
  })

  it('Extend and Auto-extend spend credits', async () => {
    const tokens = await signIn()
    await store.updateAccount(tokens.user.id, '', (a) => ({
      ...a,
      trialSessionsUsed: 5,
      credits: 3
    }))
    const { sessionId } = (
      await app.inject({ method: 'POST', url: '/usage/session/start', headers: auth(tokens) })
    ).json()
    const ext = await app.inject({
      method: 'POST',
      url: '/usage/session/extend',
      headers: auth(tokens),
      payload: { sessionId }
    })
    expect(ext.json()).toMatchObject({
      status: 'extended',
      credits: { credits: 1, session: { minutesLeft: 120 } }
    })
    await app.inject({
      method: 'PUT',
      url: '/account/auto-extend',
      headers: auth(tokens),
      payload: { enabled: true }
    })
    expect((await store.getAccount(tokens.user.id, '')).autoExtend).toBe(true)
  })
})

describe('proxies', () => {
  it('streams answers as server-sent events and records the tokens', async () => {
    const tokens = await signIn()
    const res = await app.inject({
      method: 'POST',
      url: '/llm/stream',
      headers: auth(tokens),
      payload: {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        system: 'Be brief.',
        messages: [{ role: 'user', content: 'Hi' }],
        temperature: 0.3,
        maxTokens: 200
      }
    })
    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(creditsOf(res).plan).toBe('trial')
    const events = res.body
      .trim()
      .split('\n\n')
      .map((block) => block.split('\n')[0]!.replace('event: ', ''))
    expect(events).toEqual(['delta', 'delta', 'usage', 'credits', 'done'])
    expect(res.body).toContain('"text":"Hello "')
    expect(await store.usageSince(tokens.user.id, 'llm_tokens', new Date(0))).toBe(150)
  })

  it('only serves listed models and refuses users without credits', async () => {
    const tokens = await signIn()
    const body = {
      provider: 'openai',
      model: 'gpt-7-ultra',
      system: '',
      messages: [{ role: 'user', content: 'x' }],
      temperature: 0,
      maxTokens: 10
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/llm/stream',
          headers: auth(tokens),
          payload: body
        })
      ).statusCode
    ).toBe(400)
    // Changed outside the server's routes (as a webhook would): the cached entitlement may
    // still be used until it's too old (maxStaleMs, 2 minutes), then the user is refused.
    await store.updateAccount(tokens.user.id, '', (a) => ({ ...a, trialSessionsUsed: 5 }))
    clock = new Date(clock.getTime() + 3 * 60_000)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/llm/stream',
          headers: auth(tokens),
          payload: { ...body, model: 'gpt-6-luna' }
        })
      ).statusCode
    ).toBe(402)
  })

  it('returns embeddings as base64 float32', async () => {
    const tokens = await signIn()
    const res = await app.inject({
      method: 'POST',
      url: '/embeddings',
      headers: auth(tokens),
      payload: {
        provider: 'openai',
        model: 'text-embedding-3-small',
        purpose: 'query',
        texts: ['a', 'b']
      }
    })
    // Decoded buffers can sit inside a shared pool: respect the byte offset.
    const bytes = Buffer.from(res.json().vectors[1], 'base64')
    expect(bytes).toHaveLength(12)
    const second = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
    expect(Array.from(second.slice(0, 3))).toEqual([1, 0.5, -1])
  })

  it('STT: a short-lived token where the provider has one, the proxy otherwise', async () => {
    const tokens = await signIn()
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/stt/token',
          headers: auth(tokens),
          payload: { provider: 'deepgram' }
        })
      ).statusCode
    ).toBe(402)
    await app.inject({ method: 'POST', url: '/usage/session/start', headers: auth(tokens) })
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/stt/token',
          headers: auth(tokens),
          payload: { provider: 'deepgram' }
        })
      ).json()
    ).toMatchObject({ kind: 'token', token: 'dg-temp', auth: 'bearer' })
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/stt/token',
          headers: auth(tokens),
          payload: { provider: 'speechmatics' }
        })
      ).json()
    ).toEqual({
      kind: 'proxy',
      provider: 'speechmatics',
      url: 'ws://localhost:8787/stt/proxy/speechmatics'
    })
  })

  it('the STT proxy relays audio with the server key and needs a session', async () => {
    const upstream = new WebSocketServer({ port: 0 })
    const seen: { auth?: string; url?: string; bytes: number } = { bytes: 0 }
    upstream.on('connection', (ws, req) => {
      seen.auth = req.headers.authorization
      seen.url = req.url
      ws.on('message', (data, binary) => {
        if (binary) seen.bytes += (data as Buffer).length
        ws.send(JSON.stringify({ type: 'Results', echo: true }))
      })
    })
    await app.close()
    app = await buildApp({
      config,
      store,
      providers,
      now: () => clock,
      sttUpstream: () => `ws://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1/listen`
    })
    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = (app.server.address() as AddressInfo).port
    const tokens = await signIn()
    const connect = () =>
      new Promise<{ ws: WebSocket; status?: number }>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/stt/proxy/deepgram?model=nova-3`, {
          headers: { Authorization: `Token ${tokens.accessToken}` }
        })
        ws.on('open', () => resolve({ ws }))
        ws.on('unexpected-response', (_req, res) => resolve({ ws, status: res.statusCode }))
      })
    expect((await connect()).status).toBe(402) // no listening session yet
    await app.inject({ method: 'POST', url: '/usage/session/start', headers: auth(tokens) })
    const { ws } = await connect()
    const reply = new Promise<string>((resolve) => ws.on('message', (d) => resolve(d.toString())))
    ws.send(Buffer.alloc(3200), { binary: true })
    expect(JSON.parse(await reply)).toMatchObject({ echo: true })
    expect(seen).toMatchObject({
      auth: 'Token server-key-deepgram',
      url: '/v1/listen?model=nova-3',
      bytes: 3200
    })
    ws.close()
    upstream.close()
  })
})

describe('web search', () => {
  const search = (tokens: AuthTokens, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/search', headers: auth(tokens), payload })

  it('answers with sources and meters each search', async () => {
    const tokens = await signIn()
    const res = await search(tokens, { query: 'Acme funding', maxSources: 1 })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      provider: 'openai',
      model: 'gpt-6.1-terra',
      answer: 'Acme raised $40M in 2026.',
      sources: [{ title: 'TechNews', url: 'https://t.news/acme' }]
    })
    expect(res.headers['server-timing']).toMatch(/^proxy;dur=[\d.]+, upstream;dur=[\d.]+$/)
    expect(creditsOf(res).plan).toBe('trial')
    await search(tokens, { query: 'Acme CEO', provider: 'gemini' })
    expect(providers.calls).toEqual(['search:openai:Acme funding', 'search:gemini:Acme CEO'])
    expect(await store.usageSince(tokens.user.id, 'search_requests', new Date(0))).toBe(2)
    // The tokens count towards the daily answer limit too, but not as listening time.
    expect(await store.usageSince(tokens.user.id, 'llm_tokens', new Date(0))).toBe(1800)
  })

  it('validates the request and applies the daily search limit', async () => {
    const tokens = await signIn()
    for (let i = 0; i < 50; i++) await store.addUsage(tokens.user.id, 'search_requests', 1)
    expect((await search(tokens, { query: '  ' })).statusCode).toBe(400)
    expect((await search(tokens, { query: 'x', provider: 'bing' })).statusCode).toBe(400)
    const res = await search(tokens, { query: 'one more' })
    expect(res.statusCode).toBe(429)
    expect(res.json().error).toContain('search limit')
  })

  it('needs an account with credits', async () => {
    const tokens = await signIn()
    await store.updateAccount(tokens.user.id, '', (a) => ({ ...a, trialSessionsUsed: 5 }))
    expect((await search(tokens, { query: 'x' })).statusCode).toBe(402)
  })
})

describe('proxy overhead', () => {
  it('a warm request reaches the provider in < 30 ms even when the database is slow', async () => {
    // Every store call takes 40 ms (a far-away database): only the first request may wait.
    const slow = new MemoryStore()
    slow.now = () => clock
    const delay = () => new Promise((r) => setTimeout(r, 40))
    for (const name of ['getAccount', 'activeSession', 'usageSince', 'addUsage'] as const) {
      const original = slow[name].bind(slow) as (...a: unknown[]) => Promise<unknown>
      ;(slow as unknown as Record<string, unknown>)[name] = async (...a: unknown[]) => {
        await delay()
        return original(...a)
      }
    }
    let reachedProvider = 0
    let release: () => void = () => {}
    const fast: Providers = {
      ...fakeProviders(),
      async *streamLlm() {
        reachedProvider = performance.now()
        yield { text: 'first' }
        await new Promise<void>((r) => (release = r)) // the model is still thinking
        yield { text: ' second' }
        yield { usage: { inputTokens: 10, outputTokens: 2 } }
      }
    }
    const fastApp = await buildApp({ config, store: slow, providers: fast, now: () => clock })
    await fastApp.listen({ port: 0, host: '127.0.0.1' })
    try {
      const url = `http://127.0.0.1:${(fastApp.server.address() as AddressInfo).port}`
      const dev = await fetch(`${url}/auth/dev-login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'fast@example.com' })
      })
      const { accessToken } = (await dev.json()) as AuthTokens
      const ask = async () => {
        const started = performance.now()
        const res = await fetch(`${url}/llm/stream`, {
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            provider: 'anthropic',
            model: 'claude-haiku-5-5',
            system: '',
            messages: [{ role: 'user', content: 'Hi' }],
            temperature: 0,
            maxTokens: 50
          })
        })
        const reader = res.body!.getReader()
        const first = new TextDecoder().decode((await reader.read()).value)
        const firstAt = performance.now()
        release()
        while (!(await reader.read()).done) {
          // drain
        }
        return {
          overhead: reachedProvider - started,
          toFirstDelta: firstAt - started,
          first,
          timing: res.headers.get('server-timing') ?? ''
        }
      }
      const cold = await ask()
      expect(cold.overhead).toBeGreaterThan(40) // one parallel round trip to the slow store
      const warm = await ask()
      // The first delta arrives on its own, before the model has finished (no buffering).
      expect(warm.first).toContain('"text":"first"')
      expect(warm.first).not.toContain('second')
      expect(warm.overhead).toBeLessThan(30)
      expect(warm.toFirstDelta).toBeLessThan(30)
      expect(Number(/proxy;dur=([\d.]+)/.exec(warm.timing)?.[1])).toBeLessThan(30)
    } finally {
      await fastApp.close()
    }
  })
})

describe('rate limits', () => {
  it('limits each user (429 with Retry-After)', async () => {
    const tokens = await signIn()
    let last = 0
    for (let i = 0; i < 45; i++)
      last = (await app.inject({ method: 'GET', url: '/account', headers: auth(tokens) }))
        .statusCode
    expect(last).toBe(429)
  })
})

describe('billing', () => {
  const stripe = new Stripe('sk_test_fake')
  const stripeEvent = (event: object) => {
    const payload = JSON.stringify(event)
    const signature = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: 'whsec_test_secret'
    })
    return {
      payload,
      headers: { 'stripe-signature': signature, 'content-type': 'application/json' }
    }
  }

  it('Stripe: paid credits are added once, even if the webhook is retried', async () => {
    const tokens = await signIn()
    const event = {
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_1',
          client_reference_id: tokens.user.id,
          payment_status: 'paid',
          amount_total: 600,
          currency: 'usd',
          customer: 'cus_1',
          metadata: { product: 'credits', quantity: '3', userId: tokens.user.id }
        }
      }
    }
    const first = await app.inject({
      method: 'POST',
      url: '/webhooks/stripe',
      ...stripeEvent(event)
    })
    expect(first.json()).toEqual({ result: 'applied' })
    expect(
      (await app.inject({ method: 'POST', url: '/webhooks/stripe', ...stripeEvent(event) })).json()
    ).toEqual({ result: 'duplicate' })
    expect(await store.getAccount(tokens.user.id, '')).toMatchObject({
      credits: 3,
      plan: 'credits'
    })
  })

  it('Stripe: a subscription checkout starts the plan; a forged event is refused', async () => {
    const tokens = await signIn()
    const event = {
      id: 'evt_2',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_2',
          client_reference_id: tokens.user.id,
          subscription: 'sub_1',
          customer: 'cus_2',
          amount_total: 1900,
          currency: 'usd',
          metadata: { product: 'monthly' }
        }
      }
    }
    await app.inject({ method: 'POST', url: '/webhooks/stripe', ...stripeEvent(event) })
    expect(await store.getAccount(tokens.user.id, '')).toMatchObject({
      plan: 'monthly',
      planStatus: 'active',
      stripeSubscriptionId: 'sub_1'
    })
    const forged = await app.inject({
      method: 'POST',
      url: '/webhooks/stripe',
      payload: JSON.stringify(event),
      headers: { 'stripe-signature': 't=1,v1=bad', 'content-type': 'application/json' }
    })
    expect(forged.statusCode).toBe(400)
  })

  it('Razorpay: a paid payment link adds credits; bad signatures are refused', async () => {
    const tokens = await signIn()
    const payload = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: {
          entity: {
            id: 'plink_1',
            amount_paid: 44700,
            notes: { userId: tokens.user.id, product: 'credits', quantity: '3' }
          }
        }
      }
    })
    const signature = createHmac('sha256', 'rzp_webhook_secret').update(payload).digest('hex')
    const ok = await app.inject({
      method: 'POST',
      url: '/webhooks/razorpay',
      payload,
      headers: {
        'x-razorpay-signature': signature,
        'x-razorpay-event-id': 'rzp_evt_1',
        'content-type': 'application/json'
      }
    })
    expect(ok.json()).toEqual({ result: 'applied' })
    expect((await store.getAccount(tokens.user.id, '')).credits).toBe(3)
    const bad = await app.inject({
      method: 'POST',
      url: '/webhooks/razorpay',
      payload,
      headers: { 'x-razorpay-signature': 'nope', 'content-type': 'application/json' }
    })
    expect(bad.statusCode).toBe(400)
  })

  it('Razorpay checkout creates a hosted payment link with the user in the notes', async () => {
    const requests: { url: string; body: Record<string, unknown> }[] = []
    const billing = createBilling(config, store, {
      fetch: (async (url: string, init: RequestInit) => {
        requests.push({ url, body: JSON.parse(String(init.body)) })
        return new Response(JSON.stringify({ short_url: 'https://rzp.io/l/abc' }), { status: 200 })
      }) as typeof fetch
    })
    const url = await billing.checkout(
      { id: 'user-1', email: 'pat@example.com' },
      { product: 'credits', quantity: 2, gateway: 'razorpay' }
    )
    expect(url).toBe('https://rzp.io/l/abc')
    expect(requests[0]).toMatchObject({
      url: 'https://api.razorpay.com/v1/payment_links',
      body: {
        amount: 29_800,
        currency: 'INR',
        notes: { userId: 'user-1', product: 'credits', quantity: '2' }
      }
    })
  })
})
