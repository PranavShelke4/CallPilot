/**
 * The CallPilot cloud API. buildApp() takes its dependencies (store, providers, billing,
 * clock) so tests run it against memory stores and fake providers.
 */
import { randomUUID } from 'node:crypto'
import websocket from '@fastify/websocket'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import WebSocket from 'ws'
import { z, ZodError } from 'zod'
import { AuthError, bearer, createVerifier, registerAuthRoutes, type AuthUser } from './auth.js'
import { BillingError, createBilling, type Billing } from './billing.js'
import type { Config } from './config.js'
import {
  CREDITS_HEADER,
  type AccountResponse,
  type CloudSttProvider,
  type HeartbeatResponse,
  type LlmStreamEvents,
  type PriceInfo,
  type SessionStartResponse,
  type SttTokenResponse
} from './contract.js'
import {
  creditsView,
  extendSession,
  hasEntitlement,
  heartbeat,
  LIMITS,
  startSession,
  type Account
} from './plans.js'
import {
  ALLOWED_EMBEDDING_MODELS,
  ALLOWED_MODELS,
  createProviders,
  ProviderError,
  type Providers
} from './providers.js'
import { RateLimiter } from './rateLimit.js'
import type { Store } from './store.js'

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser | undefined
    rawBody?: Buffer
  }
  interface FastifyContextConfig {
    authRoute?: boolean
  }
}

export interface AppDeps {
  config: Config
  store: Store
  providers?: Providers
  billing?: Billing
  verify?: (token: string) => Promise<AuthUser>
  now?: () => Date
  /** Tests: where the speech-to-text proxy connects (default: the real provider). */
  sttUpstream?: (provider: CloudSttProvider) => string
}

const STT_PROVIDERS = ['deepgram', 'assemblyai', 'speechmatics', 'openai'] as const
const UPSTREAM: Record<CloudSttProvider, { url: string; header: (key: string) => string }> = {
  deepgram: { url: 'wss://api.deepgram.com/v1/listen', header: (k) => `Token ${k}` },
  assemblyai: { url: 'wss://streaming.assemblyai.com/v3/ws', header: (k) => k },
  speechmatics: { url: 'wss://global.rt.speechmatics.com/v2', header: (k) => `Bearer ${k}` },
  openai: { url: 'wss://api.openai.com/v1/realtime', header: (k) => `Bearer ${k}` }
}

const llmBody = z.strictObject({
  provider: z.enum(['anthropic', 'openai', 'gemini']),
  model: z.string().max(100),
  system: z.string().max(200_000),
  messages: z
    .array(
      z.strictObject({ role: z.enum(['user', 'assistant']), content: z.string().max(400_000) })
    )
    .min(1)
    .max(100),
  images: z.array(z.string().max(15_000_000)).max(6).optional(),
  documents: z
    .array(z.strictObject({ name: z.string().max(260), data: z.string().max(28_000_000) }))
    .max(5)
    .optional(),
  temperature: z.number().min(0).max(2),
  maxTokens: z.number().int().min(1).max(8000)
})

const startOfDay = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, store } = deps
  const now = deps.now ?? (() => new Date())
  const providers = deps.providers ?? createProviders(config)
  const billing = deps.billing ?? createBilling(config, store, { now })
  const verify = deps.verify ?? createVerifier(config)
  const limiter = new RateLimiter(() => now().getTime())

  const app = Fastify({
    logger: config.NODE_ENV !== 'test',
    bodyLimit: 40 * 1024 * 1024,
    trustProxy: true
  })
  await app.register(websocket)

  // --- errors ---------------------------------------------------------------------------
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ZodError)
      return reply
        .code(400)
        .send({ error: 'Invalid request', issues: error.issues.map((i) => i.message) })
    if (error instanceof AuthError) return reply.code(401).send({ error: error.message })
    if (error instanceof BillingError || error instanceof ProviderError)
      return reply.code(error.status).send({ error: error.message })
    const status = (error as { statusCode?: number }).statusCode
    if (status && status < 500) return reply.code(status).send({ error: (error as Error).message })
    app.log.error(error)
    return reply.code(500).send({ error: 'Something went wrong' })
  })

  // --- rate limits: per IP on every request, per user once signed in ---------------------
  app.addHook('onRequest', async (req, reply) => {
    const isAuth = req.routeOptions.config?.authRoute === true
    const wait = limiter.hit(
      `ip:${req.ip}${isAuth ? ':auth' : ''}`,
      isAuth ? 20 : config.RATE_LIMIT_IP
    )
    if (wait)
      return reply
        .code(429)
        .header('retry-after', String(wait))
        .send({ error: 'Too many requests' })
  })

  /** preHandler for signed-in routes: verifies the token and applies the per-user limit. */
  async function authenticate(req: FastifyRequest, reply: FastifyReply) {
    const token = bearer(req.headers.authorization)
    if (!token) return reply.code(401).send({ error: 'Sign in to CallPilot cloud' })
    req.user = await verify(token)
    const wait = limiter.hit(`user:${req.user.id}`, config.RATE_LIMIT_USER)
    if (wait)
      return reply
        .code(429)
        .header('retry-after', String(wait))
        .send({ error: 'Too many requests' })
  }

  /** Remaining credits on every signed-in response. */
  async function creditsFor(user: AuthUser) {
    const [account, session] = await Promise.all([
      store.getAccount(user.id, user.email),
      store.activeSession(user.id)
    ])
    return creditsView(account, session, now())
  }
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.user && !reply.hasHeader(CREDITS_HEADER) && reply.statusCode < 500) {
      reply.header(CREDITS_HEADER, JSON.stringify(await creditsFor(req.user)))
    }
    return payload
  })

  const signedIn = { preHandler: authenticate }
  const userOf = (req: FastifyRequest) => req.user!

  app.get('/health', async () => ({ ok: true }))
  registerAuthRoutes(app, config, store, verify, now)

  // --- account ---------------------------------------------------------------------------
  const prices = (): PriceInfo[] => {
    const split = (s: string) => {
      const [a = s, b = s] = s.split('/').map((x) => x.trim())
      return { stripe: a, razorpay: b }
    }
    return [
      { product: 'monthly', label: 'Monthly', ...split(config.PRICE_MONTHLY_DISPLAY) },
      { product: 'yearly', label: 'Yearly', ...split(config.PRICE_YEARLY_DISPLAY) },
      {
        product: 'credits',
        label: '1 credit (60 min, never expires)',
        ...split(config.PRICE_CREDIT_DISPLAY)
      }
    ]
  }

  app.get('/account', signedIn, async (req): Promise<AccountResponse> => {
    const user = userOf(req)
    return {
      user,
      credits: await creditsFor(user),
      usage: await store.usageByDay(user.id, 30),
      prices: prices()
    }
  })

  app.put('/account/auto-extend', signedIn, async (req) => {
    const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(req.body)
    const user = userOf(req)
    await store.updateAccount(user.id, user.email, (a) => ({ ...a, autoExtend: enabled }))
    return { ok: true }
  })

  // --- listening sessions and metering --------------------------------------------------
  app.post(
    '/usage/session/start',
    signedIn,
    async (req, reply): Promise<SessionStartResponse | void> => {
      const user = userOf(req)
      const existing = await store.activeSession(user.id)
      if (existing) return { sessionId: existing.id, credits: await creditsFor(user) }
      let started: ReturnType<typeof startSession> | null = null
      await store.updateAccount(user.id, user.email, (a) => {
        started = startSession(a, randomUUID(), now())
        return started.ok ? started.account : a
      })
      const result = started as ReturnType<typeof startSession> | null
      if (!result?.ok)
        return reply
          .code(402)
          .send({
            error: 'Out of credits: upgrade or buy credits to keep listening.',
            credits: await creditsFor(user)
          })
      await store.saveSession(result.session)
      return { sessionId: result.session.id, credits: await creditsFor(user) }
    }
  )

  const sessionBody = z.strictObject({ sessionId: z.uuid() })
  async function ownSession(req: FastifyRequest) {
    const { sessionId } = sessionBody.parse(req.body)
    const s = await store.getSession(sessionId)
    if (!s || s.userId !== userOf(req).id)
      throw Object.assign(new Error('Unknown session'), { statusCode: 404 })
    return s
  }

  app.post('/usage/heartbeat', signedIn, async (req): Promise<HeartbeatResponse> => {
    const user = userOf(req)
    const session = await ownSession(req)
    let result: ReturnType<typeof heartbeat> | null = null
    await store.updateAccount(user.id, user.email, (a) => {
      result = heartbeat(a, session, now())
      return result.account
    })
    const r = result as unknown as ReturnType<typeof heartbeat>
    await store.saveSession(r.session)
    if (r.minutes > 0)
      await store.addUsage(user.id, 'audio_minutes', r.minutes, {
        sessionId: session.id,
        source: session.source
      })
    return { status: r.status, credits: await creditsFor(user) }
  })

  app.post(
    '/usage/session/extend',
    signedIn,
    async (req, reply): Promise<HeartbeatResponse | void> => {
      const user = userOf(req)
      const session = await ownSession(req)
      let extended: ReturnType<typeof extendSession> | null = null
      await store.updateAccount(user.id, user.email, (a: Account) => {
        extended = extendSession(a, session, now())
        return extended.ok ? extended.account : a
      })
      const e = extended as ReturnType<typeof extendSession> | null
      if (!e?.ok) return reply.code(402).send({ error: 'No credits left to extend the session.' })
      await store.saveSession(e.session)
      return { status: 'extended', credits: await creditsFor(user) }
    }
  )

  app.post('/usage/session/end', signedIn, async (req) => {
    const session = await ownSession(req)
    await store.saveSession({ ...session, ended: true })
    return { ok: true }
  })

  // --- LLM (server-sent events) -----------------------------------------------------------
  app.post('/llm/stream', signedIn, async (req, reply) => {
    const user = userOf(req)
    const body = llmBody.parse(req.body)
    if (!ALLOWED_MODELS[body.provider].includes(body.model))
      return reply.code(400).send({ error: `Model ${body.model} isn't available in the cloud` })
    const [account, active] = await Promise.all([
      store.getAccount(user.id, user.email),
      store.activeSession(user.id)
    ])
    if (!hasEntitlement(account, active, now()))
      return reply.code(402).send({ error: 'Out of credits: upgrade or buy credits.' })
    const usedToday = await store.usageSince(user.id, 'llm_tokens', startOfDay(now()))
    if (usedToday >= LIMITS.dailyTokens[account.plan])
      return reply
        .code(429)
        .send({ error: "You've reached today's answer limit; it resets at midnight UTC." })

    const abort = new AbortController()
    req.raw.on('close', () => abort.abort())
    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      [CREDITS_HEADER]: JSON.stringify(creditsView(account, active, now()))
    })
    const send = <K extends keyof LlmStreamEvents>(event: K, data: LlmStreamEvents[K]) => {
      if (!reply.raw.writableEnded)
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    let tokens = 0
    try {
      for await (const chunk of providers.streamLlm(body, abort.signal)) {
        if (chunk.text) send('delta', { text: chunk.text })
        if (chunk.usage) {
          tokens = chunk.usage.inputTokens + chunk.usage.outputTokens
          send('usage', chunk.usage)
        }
      }
      if (tokens)
        await store.addUsage(user.id, 'llm_tokens', tokens, {
          provider: body.provider,
          model: body.model
        })
      send('credits', await creditsFor(user))
      send('done', {})
    } catch (error) {
      if (!abort.signal.aborted) {
        const status = (error as { status?: number }).status
        send('error', {
          kind: status === 429 ? 'rate_limit' : status && status >= 500 ? 'server' : 'provider',
          message: error instanceof Error ? error.message : 'The model failed',
          ...(status ? { status } : {})
        })
      }
    } finally {
      reply.raw.end()
    }
  })

  // --- embeddings ------------------------------------------------------------------------
  app.post('/embeddings', signedIn, async (req, reply) => {
    const user = userOf(req)
    const body = z
      .strictObject({
        provider: z.enum(['openai', 'gemini']),
        model: z.string().max(100),
        purpose: z.enum(['document', 'query']),
        texts: z.array(z.string().max(40_000)).min(1).max(256)
      })
      .parse(req.body)
    if (!ALLOWED_EMBEDDING_MODELS[body.provider].includes(body.model))
      return reply.code(400).send({ error: `Model ${body.model} isn't available` })
    const [account, active] = await Promise.all([
      store.getAccount(user.id, user.email),
      store.activeSession(user.id)
    ])
    if (!hasEntitlement(account, active, now()))
      return reply.code(402).send({ error: 'Out of credits: upgrade or buy credits.' })
    const vectors = await providers.embed(body.provider, body.model, body.texts, body.purpose)
    await store.addUsage(user.id, 'embedding_tokens', Math.ceil(body.texts.join('').length / 4), {
      model: body.model
    })
    return {
      model: body.model,
      vectors: vectors.map((v) =>
        Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64')
      )
    }
  })

  // --- speech-to-text --------------------------------------------------------------------
  const proxyUrl = (provider: CloudSttProvider) =>
    `${config.PUBLIC_URL.replace(/^http/, 'ws')}/stt/proxy/${provider}`

  app.post('/stt/token', signedIn, async (req, reply): Promise<SttTokenResponse | void> => {
    const user = userOf(req)
    const { provider } = z.strictObject({ provider: z.enum(STT_PROVIDERS) }).parse(req.body)
    if (!(await store.activeSession(user.id)))
      return reply
        .code(402)
        .send({ error: 'Start a listening session first (POST /usage/session/start).' })
    const token = await providers.sttToken(provider).catch((error: unknown) => {
      app.log.warn(`STT token for ${provider} failed, using the proxy: ${String(error)}`)
      return null
    })
    return token ?? { kind: 'proxy', provider, url: proxyUrl(provider) }
  })

  // The app connects here with its CallPilot token in place of the provider key (in that
  // provider's header format); audio is relayed to the provider with the server's key.
  app.get<{ Params: { provider: string } }>(
    '/stt/proxy/:provider',
    {
      websocket: true,
      preValidation: async (req, reply) => {
        const raw = req.headers.authorization ?? ''
        const token = raw.replace(/^(Token|Bearer)\s+/i, '').trim()
        if (!token) return reply.code(401).send({ error: 'Sign in to CallPilot cloud' })
        req.user = await verify(token).catch(() => undefined)
        if (!req.user) return reply.code(401).send({ error: 'Invalid or expired token' })
        if (!(STT_PROVIDERS as readonly string[]).includes(req.params.provider))
          return reply.code(404).send({ error: 'Unknown provider' })
        if (!(await store.activeSession(req.user.id)))
          return reply.code(402).send({ error: 'No active listening session' })
      }
    },
    (socket, req) => {
      const provider = req.params.provider as CloudSttProvider
      const user = req.user!
      const key = providers.sttKey(provider)
      if (!key) {
        socket.close(1011, 'Provider not configured')
        return
      }
      const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
      const base = deps.sttUpstream?.(provider) ?? UPSTREAM[provider].url
      const upstream = new WebSocket(`${base}${query}`, {
        headers: { Authorization: UPSTREAM[provider].header(key) }
      })
      const pending: { data: WebSocket.RawData; binary: boolean }[] = []
      let audioBytes = 0
      socket.on('message', (data: WebSocket.RawData, binary: boolean) => {
        if (binary) audioBytes += (data as Buffer).length
        else if (provider === 'openai') {
          const text = data.toString()
          const audio = /"audio"\s*:\s*"([^"]*)"/.exec(text)?.[1]
          if (audio) audioBytes += Math.floor((audio.length * 3) / 4) * (32_000 / 48_000) // 24 kHz -> 16 kHz-equivalent bytes
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary })
        else pending.push({ data, binary })
      })
      upstream.on('open', () => {
        for (const p of pending.splice(0)) upstream.send(p.data, { binary: p.binary })
      })
      upstream.on(
        'message',
        (data, binary) => socket.readyState === WebSocket.OPEN && socket.send(data, { binary })
      )
      upstream.on(
        'close',
        (code, reason) =>
          socket.readyState === WebSocket.OPEN && socket.close(code === 1005 ? 1000 : code, reason)
      )
      upstream.on(
        'error',
        () => socket.readyState === WebSocket.OPEN && socket.close(1011, 'Upstream error')
      )
      const watch = setInterval(async () => {
        const active = await store.activeSession(user.id).catch(() => null)
        if (!active) socket.close(4402, 'Session ended: out of credits')
      }, 30_000)
      socket.on('close', () => {
        clearInterval(watch)
        upstream.close()
        if (audioBytes)
          void store
            .addUsage(user.id, 'audio_minutes', 0, {
              provider,
              audioSeconds: Math.round(audioBytes / 32_000)
            })
            .catch(() => {})
      })
    }
  )

  // --- billing ---------------------------------------------------------------------------
  app.post('/billing/checkout', signedIn, async (req) => {
    const body = z
      .strictObject({
        product: z.enum(['monthly', 'yearly', 'credits']),
        quantity: z.number().int().min(1).max(100).optional(),
        gateway: z.enum(['stripe', 'razorpay'])
      })
      .parse(req.body)
    return { url: await billing.checkout(userOf(req), body) }
  })

  app.get('/billing/done', async (req, reply) => {
    const ok = (req.query as { status?: string }).status === 'success'
    return reply
      .type('text/html')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
      .send(
        `<!doctype html><meta charset="utf-8"><title>CallPilot</title><body style="font:16px system-ui;background:#0f0f10;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0"><p>${ok ? 'Payment received. Your CallPilot account updates in a few seconds; you can close this tab.' : 'Checkout cancelled. Nothing was charged.'}</p></body>`
      )
  })

  // Webhooks need the exact raw body for signature checks.
  await app.register(async (hooks) => {
    hooks.removeAllContentTypeParsers()
    hooks.addContentTypeParser('*', { parseAs: 'buffer' }, (req, body, done) => {
      req.rawBody = body as Buffer
      done(null, undefined)
    })
    hooks.post('/webhooks/stripe', async (req) => ({
      result: await billing.stripeWebhook(
        req.rawBody ?? Buffer.alloc(0),
        req.headers['stripe-signature'] as string | undefined
      )
    }))
    hooks.post('/webhooks/razorpay', async (req) => ({
      result: await billing.razorpayWebhook(
        req.rawBody ?? Buffer.alloc(0),
        req.headers['x-razorpay-signature'] as string | undefined,
        req.headers['x-razorpay-event-id'] as string | undefined
      )
    }))
  })

  return app
}
