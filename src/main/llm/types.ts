/** LLM provider interface. Implementations wrap each provider's official SDK. */

export interface ChatMsg {
  role: 'user' | 'assistant'
  content: string
}

export interface LlmUsage {
  inputTokens: number
  outputTokens: number
  /** Input tokens served from the provider's prompt cache (part of inputTokens), if reported. */
  cachedInputTokens?: number | undefined
}

export interface PdfDocument {
  name: string
  data: Buffer
}

export interface LlmStreamRequest {
  /**
   * The session-static start of the system prompt, byte-identical across a session's requests:
   * sent first, and marked for caching where the provider needs it (Anthropic cache_control).
   */
  systemPrefix?: string | undefined
  /** The rest of the system prompt (after systemPrefix), or all of it. */
  system: string
  messages: ChatMsg[]
  /** PNG/JPEG/WebP/GIF images, attached to the last user message. */
  images?: Buffer[]
  /** PDF documents, attached to the last user message (before images). */
  documents?: PdfDocument[]
  model: string
  /** Sent only to models that accept it (see llmModels.ts). */
  temperature: number
  maxTokens: number
  signal: AbortSignal
  /** Called once with the provider-reported token usage, if the provider reports it. */
  onUsage?: (usage: LlmUsage) => void
  /** Routes requests with the same prefix together, for providers that take it (OpenAI). */
  cacheKey?: string | undefined
  /**
   * JSON mode: the reply is one JSON object matching `schema` (Anthropic and OpenAI enforce the
   * schema; Groq, Cerebras and Gemini guarantee valid JSON).
   */
  json?: JsonOutput | undefined
}

export interface JsonOutput {
  /** A short name for the schema (OpenAI requires one). */
  name: string
  /** JSON Schema: an object with additionalProperties false and every property required. */
  schema: Record<string, unknown>
}

export interface LlmProvider {
  stream(req: LlmStreamRequest): AsyncIterable<string>
  listModels(): Promise<string[]>
  supportsVision(model: string): boolean
  /**
   * A tiny request (1 output token, or the provider's minimum) to open the connection before
   * the first real one. Resolves with the time to first token in ms.
   */
  warm(model: string): Promise<number>
}

/** The whole system prompt as one string: the prefix first, so it stays a stable prefix. */
export function fullSystem(req: Pick<LlmStreamRequest, 'systemPrefix' | 'system'>): string {
  const prefix = req.systemPrefix ?? ''
  if (!prefix) return req.system
  return req.system ? `${prefix}\n\n${req.system}` : prefix
}

export const WARM_SYSTEM = 'Reply with OK.'

/** warm() for any provider: one minimal streamed request, timed to its first chunk. */
export async function measureWarm(
  provider: Pick<LlmProvider, 'stream'>,
  model: string,
  timeoutMs = 10_000
): Promise<number> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  const started = performance.now()
  let firstAt: number | null = null
  try {
    for await (const chunk of provider.stream({
      system: WARM_SYSTEM,
      messages: [{ role: 'user', content: 'OK' }],
      model,
      temperature: 0,
      maxTokens: 1,
      signal: abort.signal
    })) {
      if (chunk) firstAt ??= performance.now()
    }
  } finally {
    clearTimeout(timer)
  }
  // Some models answer a 1-token request with no text: the response itself is the first token.
  return Math.round((firstAt ?? performance.now()) - started)
}

export type LlmErrorKind =
  | 'auth' // invalid key / no permission
  | 'rate_limit' // 429
  | 'server' // 5xx / overloaded
  | 'timeout'
  | 'network'
  | 'bad_request' // 400/404/422: wrong model, bad parameter
  | 'refused' // the model declined to answer
  | 'aborted' // cancelled by a newer request or the user

/** Provider-independent error. Messages never contain API keys. */
export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    message: string,
    readonly status?: number,
    /** From a Retry-After header, when present. */
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'LlmError'
  }

  get retryable(): boolean {
    return (
      this.kind === 'rate_limit' ||
      this.kind === 'server' ||
      this.kind === 'network' ||
      this.kind === 'timeout'
    )
  }
}

/** Parses a Retry-After header (seconds or HTTP date). */
export function parseRetryAfter(
  value: string | null | undefined,
  now = Date.now()
): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined
}

/** Maps an HTTP status to an error kind. */
export function kindForStatus(status: number | undefined): LlmErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate_limit'
  if (status !== undefined && (status >= 500 || status === 408 || status === 409)) return 'server'
  if (status !== undefined && status >= 400) return 'bad_request'
  return 'network'
}

/** Detects the image type from its first bytes (defaults to PNG). */
export function imageMimeType(
  image: Buffer
): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' {
  if (image[0] === 0xff && image[1] === 0xd8) return 'image/jpeg'
  if (
    image.subarray(0, 4).toString('ascii') === 'RIFF' &&
    image.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (image.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif'
  return 'image/png'
}
