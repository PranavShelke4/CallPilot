/**
 * Accounts are Supabase Auth users (email one-time code, or Google). The desktop app signs in
 * through the system browser:
 *
 *   app opens  {PUBLIC_URL}/auth/login            (Supabase sign-in in the browser)
 *   page posts the session to /auth/handoff       -> one-time code (60 s, single use)
 *   page opens callpilot://auth?token=<code>      (the app's registered protocol)
 *   app posts the code to /auth/exchange          -> access + refresh tokens
 *
 * The deep link carries a one-time code, never a real token: URLs can end up in browser
 * history and logs. Access tokens are verified locally against the project's JWKS (or the
 * legacy HS256 secret); /auth/refresh renews them.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import type { FastifyInstance } from 'fastify'
import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose'
import { z } from 'zod'
import type { Config } from './config.js'
import type { AuthTokens } from './contract.js'
import type { Store } from './store.js'

export interface AuthUser {
  id: string
  email: string
}

export class AuthError extends Error {}

const HANDOFF_SECONDS = 60
const DEV_ISSUER = 'callpilot-dev'

export function createVerifier(config: Config): (token: string) => Promise<AuthUser> {
  const devKey = new TextEncoder().encode(config.DEV_JWT_SECRET)
  const legacyKey = config.SUPABASE_JWT_SECRET
    ? new TextEncoder().encode(config.SUPABASE_JWT_SECRET)
    : null
  const jwks = config.SUPABASE_URL
    ? createRemoteJWKSet(new URL(`${config.SUPABASE_URL}/auth/v1/.well-known/jwks.json`))
    : null
  const toUser = (p: JWTPayload): AuthUser => {
    if (!p.sub) throw new AuthError('Token has no subject')
    return { id: p.sub, email: typeof p['email'] === 'string' ? p['email'] : '' }
  }
  return async (token: string) => {
    if (config.DEV_AUTH === '1') {
      try {
        const { payload } = await jwtVerify(token, devKey, {
          issuer: DEV_ISSUER,
          audience: 'access'
        })
        return toUser(payload)
      } catch {
        // not a dev token: try Supabase below
      }
    }
    if (!config.SUPABASE_URL) throw new AuthError('Sign-in is not configured')
    const options = { issuer: `${config.SUPABASE_URL}/auth/v1`, audience: 'authenticated' }
    try {
      const { payload } = legacyKey
        ? await jwtVerify(token, legacyKey, options)
        : await jwtVerify(token, jwks!, options)
      return toUser(payload)
    } catch {
      throw new AuthError('Invalid or expired token')
    }
  }
}

/** Reads `Authorization: Bearer <token>`. */
export function bearer(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  return match?.[1] ?? null
}

// --- handoff encryption (AES-256-GCM) ------------------------------------------------------

function key(secret: string): Buffer {
  return createHash('sha256').update(secret).digest()
}

export function seal(secret: string, plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(secret), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

export function unseal(secret: string, sealed: string): string {
  const raw = Buffer.from(sealed, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key(secret), raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

const hashCode = (code: string) => createHash('sha256').update(code).digest('hex')

async function devTokens(config: Config, email: string): Promise<AuthTokens> {
  const id = `00000000-0000-4000-8000-${createHash('sha256').update(email).digest('hex').slice(0, 12)}`
  const key = new TextEncoder().encode(config.DEV_JWT_SECRET)
  const expiresAt = Math.floor(Date.now() / 1000) + 3600
  const accessToken = await new SignJWT({ email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(id)
    .setIssuer(DEV_ISSUER)
    .setAudience('access')
    .setExpirationTime(expiresAt)
    .sign(key)
  const refreshToken = await new SignJWT({ email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(id)
    .setIssuer(DEV_ISSUER)
    .setAudience('refresh')
    .setExpirationTime('30d')
    .sign(key)
  return { accessToken, refreshToken, expiresAt, user: { id, email } }
}

const handoffBody = z.strictObject({
  accessToken: z.string().min(20).max(8000),
  refreshToken: z.string().min(10).max(2000),
  expiresAt: z.number().int()
})

export function registerAuthRoutes(
  app: FastifyInstance,
  config: Config,
  store: Store,
  verify: (t: string) => Promise<AuthUser>,
  now: () => Date = () => new Date()
): void {
  const anon =
    config.SUPABASE_URL && config.SUPABASE_ANON_KEY
      ? createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY, {
          auth: { persistSession: false, autoRefreshToken: false }
        })
      : null

  app.get('/auth/login', async (_req, reply) => {
    const nonce = randomBytes(16).toString('base64')
    reply
      .header(
        'content-security-policy',
        `default-src 'none'; script-src 'nonce-${nonce}' https://cdn.jsdelivr.net; connect-src 'self' ${config.SUPABASE_URL ?? ''}; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`
      )
      .header('referrer-policy', 'no-referrer')
      .type('text/html')
      .send(loginPage(config, nonce))
  })

  // The browser page hands over its Supabase session; the app gets a one-time code.
  app.post('/auth/handoff', { config: { authRoute: true } }, async (req, reply) => {
    const body = handoffBody.parse(req.body)
    const user = await verify(body.accessToken)
    const code = randomBytes(32).toString('base64url')
    const tokens: AuthTokens = { ...body, user }
    await store.putHandoff(
      hashCode(code),
      seal(config.HANDOFF_SECRET, JSON.stringify(tokens)),
      new Date(now().getTime() + HANDOFF_SECONDS * 1000)
    )
    return reply.send({
      code,
      deepLink: `${config.APP_DEEP_LINK}?token=${encodeURIComponent(code)}`
    })
  })

  app.post('/auth/exchange', { config: { authRoute: true } }, async (req, reply) => {
    const { code } = z.strictObject({ code: z.string().min(20).max(200) }).parse(req.body)
    const sealed = await store.takeHandoff(hashCode(code))
    if (!sealed)
      return reply.code(401).send({ error: 'This sign-in link has expired. Sign in again.' })
    return reply.send(JSON.parse(unseal(config.HANDOFF_SECRET, sealed)) as AuthTokens)
  })

  app.post('/auth/refresh', { config: { authRoute: true } }, async (req, reply) => {
    const { refreshToken } = z
      .strictObject({ refreshToken: z.string().min(10).max(2000) })
      .parse(req.body)
    if (config.DEV_AUTH === '1' && refreshToken.split('.').length === 3) {
      try {
        const { payload } = await jwtVerify(
          refreshToken,
          new TextEncoder().encode(config.DEV_JWT_SECRET),
          { issuer: DEV_ISSUER, audience: 'refresh' }
        )
        return reply.send(await devTokens(config, String(payload['email'] ?? '')))
      } catch {
        // fall through to Supabase
      }
    }
    if (!anon) return reply.code(401).send({ error: 'Sign in again.' })
    const { data, error } = await anon.auth.refreshSession({ refresh_token: refreshToken })
    if (error || !data.session || !data.user)
      return reply.code(401).send({ error: 'Your session expired. Sign in again.' })
    const tokens: AuthTokens = {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
      user: { id: data.user.id, email: data.user.email ?? '' }
    }
    return reply.send(tokens)
  })

  // Local development only (refused in production by loadConfig).
  if (config.DEV_AUTH === '1') {
    app.post('/auth/dev-login', { config: { authRoute: true } }, async (req) => {
      const { email } = z.strictObject({ email: z.string().email() }).parse(req.body)
      return devTokens(config, email)
    })
  }
}

function loginPage(config: Config, nonce: string): string {
  const settings = JSON.stringify({
    supabaseUrl: config.SUPABASE_URL ?? null,
    anonKey: config.SUPABASE_ANON_KEY ?? null,
    devAuth: config.DEV_AUTH === '1',
    loginUrl: `${config.PUBLIC_URL}/auth/login`
  }).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to CallPilot</title>
<style>
  body { font: 15px/1.5 system-ui, 'Segoe UI', sans-serif; background: #0f0f10; color: #eee; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  main { width: min(360px, calc(100vw - 32px)); }
  h1 { font-size: 20px; } input, button { width: 100%; box-sizing: border-box; padding: 10px; margin-top: 8px; border-radius: 8px; border: 1px solid #333; background: #1a1a1c; color: #eee; font: inherit; }
  button { background: #f5f5f5; color: #111; border: 0; font-weight: 600; cursor: pointer; } button.secondary { background: #1a1a1c; color: #eee; border: 1px solid #333; }
  p.note { color: #999; font-size: 13px; } .error { color: #f88; } [hidden] { display: none; }
</style></head>
<body><main>
  <h1>Sign in to CallPilot</h1>
  <section id="email-step">
    <input id="email" type="email" placeholder="you@example.com" autocomplete="email">
    <button id="send">Email me a sign-in code</button>
    <button id="google" class="secondary">Continue with Google</button>
    <button id="dev" class="secondary" hidden>Dev sign-in (local only)</button>
  </section>
  <section id="code-step" hidden>
    <p class="note">Enter the 6-digit code we emailed you.</p>
    <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="123456">
    <button id="verify">Sign in</button>
  </section>
  <section id="done" hidden><p>Signed in. Returning to CallPilot… You can close this tab.</p><p class="note"><a id="again" href="#" style="color:#9cf">Open CallPilot again</a></p></section>
  <p id="error" class="error"></p>
</main>
<script nonce="${nonce}" src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js"></script>
<script nonce="${nonce}">
  const cfg = ${settings};
  const $ = (id) => document.getElementById(id);
  const fail = (e) => { $('error').textContent = (e && e.message) || String(e); };
  async function handoff(session) {
    const res = await fetch('/auth/handoff', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken: session.access_token || session.accessToken, refreshToken: session.refresh_token || session.refreshToken, expiresAt: session.expires_at || session.expiresAt }) });
    if (!res.ok) throw new Error('Sign-in failed (' + res.status + ')');
    const { deepLink } = await res.json();
    ['email-step', 'code-step'].forEach((id) => $(id).hidden = true); $('done').hidden = false;
    $('again').onclick = (e) => { e.preventDefault(); location.href = deepLink; };
    location.href = deepLink;
  }
  if (cfg.devAuth) { $('dev').hidden = false; $('dev').onclick = async () => {
    try { const r = await fetch('/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: $('email').value }) });
      if (!r.ok) throw new Error('Dev sign-in failed'); await handoff(await r.json()); } catch (e) { fail(e); } }; }
  if (cfg.supabaseUrl && window.supabase) {
    const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.anonKey, { auth: { flowType: 'pkce', persistSession: false, detectSessionInUrl: true } });
    sb.auth.onAuthStateChange((event, session) => { if (session && event === 'SIGNED_IN') handoff(session).catch(fail); });
    $('send').onclick = async () => { const { error } = await sb.auth.signInWithOtp({ email: $('email').value, options: { shouldCreateUser: true } });
      if (error) return fail(error); $('email-step').hidden = true; $('code-step').hidden = false; };
    $('verify').onclick = async () => { const { error } = await sb.auth.verifyOtp({ email: $('email').value, token: $('code').value.trim(), type: 'email' }); if (error) fail(error); };
    $('google').onclick = async () => { const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: cfg.loginUrl } }); if (error) fail(error); };
  } else if (!cfg.devAuth) { fail('Sign-in is not configured on this server.'); }
</script></body></html>`
}
