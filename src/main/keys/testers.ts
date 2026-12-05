/**
 * Minimal real API calls that verify a key without spending tokens: each provider's
 * free "list models" (or "list projects") endpoint.
 *
 * Error messages are fixed strings: provider error bodies are never passed through,
 * because some echo part of the key back.
 */
import Anthropic from '@anthropic-ai/sdk'
import type { KeyProvider } from '@shared/keys'

const TIMEOUT_MS = 10_000

export interface TestOutcome {
  ok: boolean
  message: string
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>
type AnthropicFactory = (options: ConstructorParameters<typeof Anthropic>[0]) => {
  models: { list: (params: { limit: number }) => PromiseLike<unknown> }
}

export interface TesterDeps {
  fetch: FetchLike
  createAnthropic: AnthropicFactory
  /** Connects to MongoDB and pings it (nothing is written). */
  pingMongo?: (uri: string) => Promise<TestOutcome>
}

const VALID: TestOutcome = { ok: true, message: 'Key works.' }
const RATE_LIMITED: TestOutcome = { ok: true, message: 'Key works (rate limited right now).' }
const INVALID: TestOutcome = { ok: false, message: 'Invalid API key.' }

function unreachable(label: string): TestOutcome {
  return { ok: false, message: `Couldn't reach ${label}. Check your internet connection.` }
}

function fromStatus(label: string, status: number): TestOutcome {
  if (status >= 200 && status < 300) return VALID
  if (status === 401) return INVALID
  if (status === 403) return { ok: false, message: 'Key was rejected (no permission).' }
  if (status === 429) return RATE_LIMITED
  if (status >= 500)
    return { ok: false, message: `${label} is having problems (HTTP ${status}). Try again later.` }
  return { ok: false, message: `${label} returned HTTP ${status}.` }
}

async function testWithFetch(
  label: string,
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  mapStatus: (status: number, response: Response) => Promise<TestOutcome> = async (s) =>
    fromStatus(label, s),
  request: { method: string; body?: string } = { method: 'GET' }
): Promise<TestOutcome> {
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: request.method,
      ...(request.body ? { body: request.body } : {}),
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch {
    return unreachable(label)
  }
  return mapStatus(response.status, response)
}

async function testAnthropic(key: string, deps: TesterDeps): Promise<TestOutcome> {
  // authToken: null so an ANTHROPIC_AUTH_TOKEN in the environment can't stand in for the key.
  const client = deps.createAnthropic({
    apiKey: key,
    authToken: null,
    maxRetries: 0,
    timeout: TIMEOUT_MS
  })
  try {
    await client.models.list({ limit: 1 })
    return VALID
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return INVALID
    if (error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, message: 'Key was rejected (no permission).' }
    }
    if (error instanceof Anthropic.RateLimitError) return RATE_LIMITED
    if (error instanceof Anthropic.APIConnectionError) return unreachable('Anthropic')
    if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
      return fromStatus('Anthropic', error.status)
    }
    return { ok: false, message: 'Unexpected error while testing the key.' }
  }
}

export async function testApiKey(
  provider: KeyProvider,
  key: string,
  deps: TesterDeps
): Promise<TestOutcome> {
  switch (provider) {
    case 'anthropic':
      return testAnthropic(key, deps)
    case 'openai':
      return testWithFetch('OpenAI', deps.fetch, 'https://api.openai.com/v1/models', {
        Authorization: `Bearer ${key}`
      })
    case 'gemini':
      return testWithFetch(
        'Google Gemini',
        deps.fetch,
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
        { 'x-goog-api-key': key },
        // Gemini reports a bad key as 400 with reason API_KEY_INVALID, not 401.
        async (status, response) => {
          if (status === 400) {
            const body = await response.text().catch(() => '')
            if (body.includes('API_KEY_INVALID')) return INVALID
          }
          return fromStatus('Google Gemini', status)
        }
      )
    case 'deepgram':
      return testWithFetch('Deepgram', deps.fetch, 'https://api.deepgram.com/v1/projects', {
        Authorization: `Token ${key}`
      })
    case 'assemblyai':
      // Minting a 60 s streaming token is free and needs a valid key.
      return testWithFetch(
        'AssemblyAI',
        deps.fetch,
        'https://token.assemblyai.com/v1/token',
        { Authorization: key, 'Content-Type': 'application/json' },
        undefined,
        { method: 'POST', body: JSON.stringify({ product: 'streaming', expires_in_seconds: 60 }) }
      )
    case 'groq':
      return testWithFetch('Groq', deps.fetch, 'https://api.groq.com/openai/v1/models', {
        Authorization: `Bearer ${key}`
      })
    case 'cerebras':
      return testWithFetch('Cerebras', deps.fetch, 'https://api.cerebras.ai/v1/models', {
        Authorization: `Bearer ${key}`
      })
    case 'perplexity':
      // The smallest real call: one search-model request capped at 1 output token (a fraction
      // of a cent). A rejected key is 401 before the request is looked at.
      return testWithFetch(
        'Perplexity',
        deps.fetch,
        'https://api.perplexity.ai/v1/agent',
        { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        async (status) =>
          // 400/422: the key was accepted and only the request body was refused.
          status === 400 || status === 422 ? VALID : fromStatus('Perplexity', status),
        {
          method: 'POST',
          body: JSON.stringify({
            model: 'perplexity/sonar',
            input: 'ping',
            max_output_tokens: 1
          })
        }
      )
    case 'hubspot':
      // Reading one contact: needs a valid private-app token with the contacts read scope.
      return testWithFetch(
        'HubSpot',
        deps.fetch,
        'https://api.hubapi.com/crm/v3/objects/contacts?limit=1',
        { Authorization: `Bearer ${key}` },
        async (status) =>
          status === 403
            ? { ok: false, message: 'Token works but lacks the crm.objects.contacts.read scope.' }
            : fromStatus('HubSpot', status)
      )
    case 'mongodb':
      if (!deps.pingMongo) return { ok: false, message: 'MongoDB test unavailable.' }
      return deps.pingMongo(key)
    case 'speechmatics':
      // Minting a 60 s real-time temporary key is free and needs a valid key.
      return testWithFetch(
        'Speechmatics',
        deps.fetch,
        'https://mp.speechmatics.com/v1/jwts?type=rt',
        { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        undefined,
        { method: 'POST', body: JSON.stringify({ ttl: 60 }) }
      )
  }
}
