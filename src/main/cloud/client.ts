/**
 * The CallPilot cloud client (no Electron imports: main wires it up in ./index.ts, tests
 * run it against the real server code).
 *
 * Sign-in: the browser login ends in callpilot://auth?token=<one-time code>, which is
 * exchanged here for access/refresh tokens. Tokens are kept by `storage` (encrypted with
 * safeStorage in the app) and refreshed shortly before they expire. Every response carries
 * the remaining credits, which are passed to `onState`.
 */
import {
  CREDITS_HEADER,
  type AccountResponse,
  type AuthTokens,
  type CheckoutBody,
  type CloudSttProvider,
  type CloudState,
  type Credits,
  type HeartbeatResponse,
  type LlmStreamBody,
  type LlmStreamEvents,
  type SearchBody,
  type SearchResponse,
  type SessionStartResponse,
  type SttTokenResponse
} from '@shared/cloud'
import type { SttCredentials } from '../stt/streaming'

export class CloudError extends Error {
  constructor(
    message: string,
    readonly status = 0
  ) {
    super(message)
  }
}

export interface CloudDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  settings: () => { mode: 'own-keys' | 'cloud'; url: string }
  storage: { load(): AuthTokens | null; save(tokens: AuthTokens): void; clear(): void }
  openExternal: (url: string) => Promise<void>
  onState?: (state: CloudState) => void
  now?: () => number
  /** Heartbeat interval while listening (default 60 s). */
  heartbeatMs?: number
}

const HEARTBEAT_MS = 60_000

/** Base64 little-endian float32 -> Float32Array (copying out of Buffer's shared pool). */
export function decodeVector(b64: string): Float32Array {
  const bytes = Buffer.from(b64, 'base64')
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
}

export class CloudClient {
  private tokens: AuthTokens | null | undefined
  private credits: Credits | null = null
  private error: string | null = null
  private refreshing: Promise<void> | null = null
  private session: { id: string; timer: ReturnType<typeof setInterval> } | null = null
  private starting: Promise<string | null> | null = null

  constructor(private readonly deps: CloudDeps) {}

  private get now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private loadTokens(): AuthTokens | null {
    if (this.tokens === undefined) this.tokens = this.deps.storage.load()
    return this.tokens
  }

  state(): CloudState {
    const { mode, url } = this.deps.settings()
    const tokens = this.loadTokens()
    return {
      mode,
      url,
      signedIn: !!tokens,
      email: tokens?.user.email ?? null,
      credits: this.credits,
      error: this.error
    }
  }

  /** Cloud mode is selected and the user is signed in. */
  active(): boolean {
    return this.deps.settings().mode === 'cloud' && !!this.loadTokens()
  }

  private changed(): void {
    this.deps.onState?.(this.state())
  }

  private base(): string {
    const url = this.deps.settings().url.trim().replace(/\/+$/, '')
    if (!url) throw new CloudError('Set the CallPilot cloud server URL in Settings > Account.')
    return url
  }

  // --- auth ---------------------------------------------------------------------------

  async signIn(): Promise<void> {
    await this.deps.openExternal(`${this.base()}/auth/login`)
  }

  /** Handles callpilot://auth?token=<one-time code>. */
  async handleDeepLink(link: string): Promise<boolean> {
    let code: string | null
    try {
      const url = new URL(link)
      code =
        url.protocol === 'callpilot:' && url.hostname === 'auth'
          ? url.searchParams.get('token')
          : null
    } catch {
      code = null
    }
    if (!code) return false
    const res = await this.deps.fetch(`${this.base()}/auth/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code })
    })
    if (!res.ok) {
      this.error = 'That sign-in link expired. Sign in again.'
      this.changed()
      throw new CloudError(this.error, res.status)
    }
    this.tokens = (await res.json()) as AuthTokens
    this.deps.storage.save(this.tokens)
    this.error = null
    this.changed()
    void this.account().catch(() => {}) // loads the credits
    return true
  }

  signOut(): void {
    this.stopHeartbeat()
    this.tokens = null
    this.credits = null
    this.deps.storage.clear()
    this.changed()
  }

  private async refresh(): Promise<void> {
    this.refreshing ??= (async () => {
      const tokens = this.loadTokens()
      if (!tokens) throw new CloudError('Sign in to CallPilot cloud (Settings > Account).', 401)
      const res = await this.deps.fetch(`${this.base()}/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken })
      })
      if (res.status === 401) {
        this.signOut()
        this.error = 'Your CallPilot session expired. Sign in again.'
        this.changed()
        throw new CloudError(this.error, 401)
      }
      if (!res.ok)
        throw new CloudError(`Couldn't reach CallPilot cloud (HTTP ${res.status})`, res.status)
      this.tokens = (await res.json()) as AuthTokens
      this.deps.storage.save(this.tokens)
    })().finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  /** A valid access token (refreshed a minute before it expires). */
  async accessToken(): Promise<string> {
    if (!this.loadTokens())
      throw new CloudError('Sign in to CallPilot cloud (Settings > Account).', 401)
    if (this.tokens!.expiresAt - 60 < this.now / 1000) await this.refresh()
    return this.tokens!.accessToken
  }

  // --- requests -------------------------------------------------------------------------

  /** Authenticated request; retries once after refreshing on 401; tracks the credits header. */
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const send = async () =>
      this.deps.fetch(`${this.base()}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${await this.accessToken()}`
        }
      })
    let res = await send()
    if (res.status === 401 && this.loadTokens()) {
      await this.refresh()
      res = await send()
    }
    const header = res.headers.get(CREDITS_HEADER)
    if (header) {
      try {
        this.credits = JSON.parse(header) as Credits
        this.error = null
        this.changed()
      } catch {
        // ignore a malformed header
      }
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new CloudError(body.error ?? `CallPilot cloud error (HTTP ${res.status})`, res.status)
    }
    return res
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.request(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    })
    return (await res.json()) as T
  }

  account(): Promise<AccountResponse> {
    return this.json<AccountResponse>('GET', '/account').then((a) => {
      this.credits = a.credits
      this.changed()
      return a
    })
  }

  async setAutoExtend(enabled: boolean): Promise<void> {
    await this.json('PUT', '/account/auto-extend', { enabled })
    await this.account()
  }

  /** Opens the gateway's hosted checkout page in the browser. */
  async checkout(body: CheckoutBody): Promise<void> {
    const { url } = await this.json<{ url: string }>('POST', '/billing/checkout', body)
    if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url))
      throw new CloudError('Unexpected checkout link')
    await this.deps.openExternal(url)
  }

  // --- listening sessions (metering) ----------------------------------------------------

  /**
   * Starts a metered listening session and its heartbeats. `onExpired` runs when time runs
   * out (and Auto-extend couldn't add more). Resolves to the session id, or null on failure.
   */
  startListening(onExpired: (message: string) => void): Promise<string | null> {
    const starting: Promise<string | null> = this.json<SessionStartResponse>(
      'POST',
      '/usage/session/start'
    ).then(
      ({ sessionId }) => {
        // Listening stopped (or restarted) while the start was in flight: end this session
        // on the server instead of leaving it billed with heartbeats running.
        if (this.starting !== starting) {
          void this.json('POST', '/usage/session/end', { sessionId }).catch(() => {})
          return null
        }
        this.stopHeartbeat()
        const timer = setInterval(
          () => void this.beat(onExpired),
          this.deps.heartbeatMs ?? HEARTBEAT_MS
        )
        this.session = { id: sessionId, timer }
        return sessionId
      },
      (error: unknown) => {
        this.error = error instanceof Error ? error.message : String(error)
        this.changed()
        return null
      }
    )
    this.starting = starting
    return starting
  }

  private async beat(onExpired: (message: string) => void): Promise<void> {
    const session = this.session
    if (!session) return
    try {
      const r = await this.json<HeartbeatResponse>('POST', '/usage/heartbeat', {
        sessionId: session.id
      })
      if (r.status === 'expired') {
        this.stopHeartbeat()
        onExpired('Your session time is used up. Buy credits or upgrade to keep listening.')
      }
    } catch {
      // A missed heartbeat isn't charged; the next one catches up (up to 2 minutes).
    }
  }

  async extend(): Promise<HeartbeatResponse> {
    const id = this.session?.id
    if (!id) throw new CloudError('No listening session')
    return this.json<HeartbeatResponse>('POST', '/usage/session/extend', { sessionId: id })
  }

  private stopHeartbeat(): void {
    if (this.session) clearInterval(this.session.timer)
    this.session = null
    this.starting = null
  }

  async stopListening(): Promise<void> {
    const session = this.session
    this.stopHeartbeat()
    if (session)
      await this.json('POST', '/usage/session/end', { sessionId: session.id }).catch(() => {})
  }

  /** Credentials for one speech-to-text connection (waits for the session to start). */
  async sttCredentials(provider: CloudSttProvider): Promise<SttCredentials> {
    const sessionId = await (this.starting ?? Promise.resolve(this.session?.id ?? null))
    if (!sessionId) throw new CloudError(this.error ?? 'No listening session', 402)
    const r = await this.json<SttTokenResponse>('POST', '/stt/token', { provider })
    if (r.kind === 'token') return { apiKey: r.token, auth: r.auth }
    return { apiKey: await this.accessToken(), baseUrl: r.url }
  }

  // --- embeddings and answers -----------------------------------------------------------

  async embed(
    provider: 'openai' | 'gemini',
    model: string,
    texts: string[],
    purpose: 'document' | 'query'
  ): Promise<Float32Array[]> {
    const r = await this.json<{ vectors: string[] }>('POST', '/embeddings', {
      provider,
      model,
      texts,
      purpose
    })
    return r.vectors.map(decodeVector)
  }

  /** A web search with sources, run by the server with its keys (results arrive whole). */
  async search(body: SearchBody): Promise<SearchResponse> {
    return this.json<SearchResponse>('POST', '/search', body)
  }

  /** Streams an answer (server-sent events). */
  async *streamLlm(
    body: LlmStreamBody,
    signal: AbortSignal
  ): AsyncIterable<{ text?: string; usage?: LlmStreamEvents['usage'] }> {
    const res = await this.request('/llm/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal
    })
    if (!res.body) throw new CloudError('Empty response from CallPilot cloud')
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let split: number
      while ((split = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        const event = /^event: (.+)$/m.exec(block)?.[1]
        const data = /^data: (.*)$/m.exec(block)?.[1]
        if (!event || data === undefined) continue
        const payload = JSON.parse(data) as LlmStreamEvents[keyof LlmStreamEvents]
        if (event === 'delta') yield { text: (payload as LlmStreamEvents['delta']).text }
        else if (event === 'usage') yield { usage: payload as LlmStreamEvents['usage'] }
        else if (event === 'credits') {
          this.credits = payload as Credits
          this.changed()
        } else if (event === 'error') {
          const e = payload as LlmStreamEvents['error']
          throw new CloudError(e.message, e.status ?? 502)
        }
      }
    }
  }
}
