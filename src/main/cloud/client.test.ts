/**
 * The app's cloud client against the real server code (in-process: memory store, dev
 * sign-in, fake AI providers, fake Razorpay).
 */
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AuthTokens, CloudState } from '@shared/cloud'
import { buildApp } from '../../../server/src/app'
import { createBilling } from '../../../server/src/billing'
import { loadConfig } from '../../../server/src/config'
import type { Providers } from '../../../server/src/providers'
import { MemoryStore } from '../../../server/src/store'
import { CloudClient } from './client'
import { CloudLlmProvider } from './llm'

const providers: Providers = {
  async *streamLlm() {
    yield { text: 'From ' }
    yield { text: 'the cloud.' }
    yield { usage: { inputTokens: 50, outputTokens: 5 } }
  },
  async embed(_p, _m, texts) {
    return texts.map(() => Float32Array.from([0.25, -2, 8]))
  },
  async sttToken(provider) {
    return provider === 'deepgram'
      ? {
          kind: 'token',
          provider,
          token: 'dg-temp',
          auth: 'bearer',
          expiresAt: '2030-01-01T00:00:00Z'
        }
      : null
  },
  sttKey: () => 'server-key',
  async search(provider, query) {
    return {
      provider,
      model: 'gpt-6.1-terra',
      answer: `Results for ${query}`,
      sources: [{ title: 'Source', url: 'https://example.com/a' }],
      tokens: 10
    }
  }
}

let server: Awaited<ReturnType<typeof buildApp>>
let store: MemoryStore
let base: string
let clock: Date
let opened: string[]
let saved: AuthTokens | null
let states: CloudState[]
let client: CloudClient

beforeEach(async () => {
  clock = new Date()
  store = new MemoryStore()
  store.now = () => clock
  const config = loadConfig({
    NODE_ENV: 'test',
    DEV_AUTH: '1',
    RAZORPAY_KEY_ID: 'id',
    RAZORPAY_KEY_SECRET: 'secret'
  })
  const billing = createBilling(config, store, {
    fetch: (async () =>
      new Response(JSON.stringify({ short_url: 'https://rzp.io/l/test' }), {
        status: 200
      })) as typeof fetch
  })
  server = await buildApp({ config, store, providers, billing, now: () => clock })
  await server.listen({ port: 0, host: '127.0.0.1' })
  base = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`
  opened = []
  saved = null
  states = []
  client = new CloudClient({
    fetch: (url, init) => fetch(url, init),
    settings: () => ({ mode: 'cloud', url: base }),
    storage: { load: () => saved, save: (t) => (saved = t), clear: () => (saved = null) },
    openExternal: async (url) => {
      opened.push(url)
    },
    onState: (s) => states.push(s)
  })
})

afterEach(async () => {
  await client.stopListening()
  await server.close()
})

/** What the browser sign-in page does, ending in the deep link. */
async function browserSignIn(email: string): Promise<string> {
  const tokens = (await (
    await fetch(`${base}/auth/dev-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email })
    })
  ).json()) as AuthTokens
  const res = await fetch(`${base}/auth/handoff`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt
    })
  })
  return ((await res.json()) as { deepLink: string }).deepLink
}

describe('CloudClient against the server', () => {
  it('signs in through the browser and a callpilot:// link, then stores the tokens', async () => {
    await client.signIn()
    expect(opened).toEqual([`${base}/auth/login`])
    expect(await client.handleDeepLink(await browserSignIn('sam@example.com'))).toBe(true)
    expect(client.state()).toMatchObject({
      mode: 'cloud',
      signedIn: true,
      email: 'sam@example.com'
    })
    expect(saved?.user.email).toBe('sam@example.com')
    expect(await client.handleDeepLink('https://evil.example/auth?token=x')).toBe(false)
  })

  it('tracks credits, meters a listening session and stops it when time runs out', async () => {
    await client.handleDeepLink(await browserSignIn('sam@example.com'))
    const account = await client.account()
    expect(account.credits).toMatchObject({ plan: 'trial', trialSessionsLeft: 5 })

    let expired = ''
    const fast = new CloudClient({
      fetch: (url, init) => fetch(url, init),
      settings: () => ({ mode: 'cloud', url: base }),
      storage: { load: () => saved, save: (t) => (saved = t), clear: () => (saved = null) },
      openExternal: async () => {},
      heartbeatMs: 40
    })
    const sessionId = await fast.startListening((m) => (expired = m))
    expect(sessionId).toBeTruthy()
    expect(await fast.sttCredentials('deepgram')).toEqual({ apiKey: 'dg-temp', auth: 'bearer' })
    const proxy = await fast.sttCredentials('speechmatics')
    expect(proxy.baseUrl).toMatch(/\/stt\/proxy\/speechmatics$/)
    expect(proxy.apiKey).toBe(saved!.accessToken)

    clock = new Date(clock.getTime() + 11 * 60_000) // past the 10-minute trial block
    await new Promise((r) => setTimeout(r, 200))
    expect(expired).toContain('session time is used up')
    await fast.stopListening()
  })

  it('stopping before the metered session has started ends it on the server', async () => {
    await client.handleDeepLink(await browserSignIn('quick@example.com'))
    const starting = client.startListening(() => {})
    await client.stopListening() // before the server answered
    expect(await starting).toBeNull()
    await new Promise((r) => setTimeout(r, 100))
    expect([...store.sessions.values()].every((s) => s.ended)).toBe(true)
  })

  it('streams answers, embeds, and refreshes an expired access token', async () => {
    await client.handleDeepLink(await browserSignIn('sam@example.com'))
    const provider = new CloudLlmProvider(client, 'anthropic')
    let usage
    let text = ''
    for await (const t of provider.stream({
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      model: 'claude-haiku-5-5',
      temperature: 0,
      maxTokens: 50,
      signal: new AbortController().signal,
      onUsage: (u) => (usage = u)
    }))
      text += t
    expect(text).toBe('From the cloud.')
    expect(usage).toEqual({ inputTokens: 50, outputTokens: 5 })
    expect(states.at(-1)?.credits?.plan).toBe('trial') // credits arrive with the stream

    expect(
      Array.from((await client.embed('openai', 'text-embedding-3-small', ['a'], 'query'))[0]!)
    ).toEqual([0.25, -2, 8])
    expect(await client.search({ query: 'Acme funding' })).toEqual({
      provider: 'openai',
      model: 'gpt-6.1-terra',
      answer: 'Results for Acme funding',
      sources: [{ title: 'Source', url: 'https://example.com/a' }]
    })

    saved = { ...saved!, expiresAt: Math.floor(Date.now() / 1000) - 10 }
    const fresh = new CloudClient({
      fetch: (url, init) => fetch(url, init),
      settings: () => ({ mode: 'cloud', url: base }),
      storage: { load: () => saved, save: (t) => (saved = t), clear: () => (saved = null) },
      openExternal: async () => {}
    })
    await fresh.account()
    expect(saved.expiresAt).toBeGreaterThan(Date.now() / 1000)
  })

  it('answers report "out of credits" clearly; checkout opens the hosted page', async () => {
    await client.handleDeepLink(await browserSignIn('sam@example.com'))
    await store.updateAccount(saved!.user.id, '', (a) => ({ ...a, trialSessionsUsed: 5 }))
    const provider = new CloudLlmProvider(client, 'openai')
    const run = async () => {
      for await (const _ of provider.stream({
        system: '',
        messages: [{ role: 'user', content: 'x' }],
        model: 'gpt-6-luna',
        temperature: 0,
        maxTokens: 5,
        signal: new AbortController().signal
      }))
        void _
    }
    await expect(run()).rejects.toMatchObject({
      kind: 'auth',
      message: expect.stringContaining('Out of credits')
    })
    await client.checkout({ product: 'credits', quantity: 2, gateway: 'razorpay' })
    expect(opened.at(-1)).toBe('https://rzp.io/l/test')
  })

  it('signing out forgets the tokens', async () => {
    await client.handleDeepLink(await browserSignIn('sam@example.com'))
    client.signOut()
    expect(saved).toBeNull()
    expect(client.state().signedIn).toBe(false)
    await expect(client.account()).rejects.toThrow('Sign in to CallPilot cloud')
  })
})
