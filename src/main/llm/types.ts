/** LLM provider interface. Implementations wrap each provider's official SDK. */

export interface ChatMsg {
  role: 'user' | 'assistant'
  content: string
}

export interface LlmUsage {
  inputTokens: number
  outputTokens: number
}

export interface PdfDocument {
  name: string
  data: Buffer
}

export interface LlmStreamRequest {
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
}

export interface LlmProvider {
  stream(req: LlmStreamRequest): AsyncIterable<string>
  listModels(): Promise<string[]>
  supportsVision(model: string): boolean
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
