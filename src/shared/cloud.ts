/**
 * The API contract between the CallPilot desktop app and the cloud server.
 * KEEP IN SYNC: an identical copy lives in the app at src/shared/cloud.ts (a test checks).
 */

export type PlanId = 'none' | 'trial' | 'monthly' | 'yearly' | 'credits'
export type PlanStatus = 'active' | 'past_due' | 'canceled' | 'none'
/** What pays for a listening session. */
export type SessionSource = 'trial' | 'subscription' | 'credit'

/** Header on every authenticated response: JSON of Credits. */
export const CREDITS_HEADER = 'x-callpilot-credits'

export interface Credits {
  plan: PlanId
  planStatus: PlanStatus
  /** Purchased credits left (1 credit = 60 minutes; they never expire). */
  credits: number
  trialSessionsLeft: number
  /** Subscription minutes left this period (fair use), or null without a subscription. */
  periodMinutesLeft: number | null
  periodEndsAt: string | null
  autoExtend: boolean
  /** The active listening session, if any. */
  session: {
    id: string
    source: SessionSource
    /** Credit and trial sessions run in time blocks; subscriptions have no block end. */
    endsAt: string | null
    minutesLeft: number | null
  } | null
}

export interface AuthTokens {
  accessToken: string
  refreshToken: string
  /** Unix seconds. */
  expiresAt: number
  user: { id: string; email: string }
}

export type CloudLlmProvider = 'anthropic' | 'openai' | 'gemini'

export interface LlmStreamBody {
  provider: CloudLlmProvider
  model: string
  system: string
  messages: { role: 'user' | 'assistant'; content: string }[]
  /** Base64 PNG/JPEG/WebP/GIF. */
  images?: string[] | undefined
  /** Base64 PDFs. */
  documents?: { name: string; data: string }[] | undefined
  temperature: number
  maxTokens: number
}

/** Server-sent events of /llm/stream: `event: <name>` + `data: <json>`. */
export interface LlmStreamEvents {
  delta: { text: string }
  usage: { inputTokens: number; outputTokens: number }
  credits: Credits
  error: { kind: string; message: string; status?: number }
  done: Record<string, never>
}

export interface EmbeddingsBody {
  provider: 'openai' | 'gemini'
  model: string
  purpose: 'document' | 'query'
  texts: string[]
}

export interface EmbeddingsResponse {
  model: string
  /** Base64 little-endian float32 vectors, one per text. */
  vectors: string[]
}

export type CloudSearchProvider = 'openai' | 'gemini' | 'perplexity'

/** POST /search: a web search answered with sources (results arrive whole, not streamed). */
export interface SearchBody {
  query: string
  /** Default: openai. */
  provider?: CloudSearchProvider | undefined
  /** Most sources to return (default 5). */
  maxSources?: number | undefined
}

export interface SearchResponse {
  provider: CloudSearchProvider
  model: string
  /** A short answer written from the results. */
  answer: string
  sources: { title: string; url: string }[]
}

export type CloudSttProvider = 'deepgram' | 'assemblyai' | 'speechmatics' | 'openai'

/**
 * A short-lived provider token (connect directly to the provider), or a WebSocket proxy URL
 * on the server (send the CallPilot access token in place of the provider key).
 */
export type SttTokenResponse =
  | {
      kind: 'token'
      provider: CloudSttProvider
      token: string
      /** bearer: `Authorization: Bearer <token>` · query: `?token=<token>` in the URL. */
      auth: 'bearer' | 'query'
      expiresAt: string
    }
  | { kind: 'proxy'; provider: CloudSttProvider; url: string }

export interface SessionStartResponse {
  sessionId: string
  credits: Credits
}

export interface HeartbeatResponse {
  /** extended: a credit was used to add 60 minutes (Auto-extend or Extend). */
  status: 'active' | 'extended' | 'expired'
  credits: Credits
}

export interface UsageDay {
  /** YYYY-MM-DD (UTC). */
  day: string
  audioMinutes: number
  tokens: number
}

export interface PriceInfo {
  product: 'monthly' | 'yearly' | 'credits'
  label: string
  /** Display prices, e.g. "$19" and "₹1,499". */
  stripe: string
  razorpay: string
}

export interface AccountResponse {
  user: { id: string; email: string }
  credits: Credits
  usage: UsageDay[]
  prices: PriceInfo[]
}

export interface CheckoutBody {
  product: 'monthly' | 'yearly' | 'credits'
  /** Credits to buy (product 'credits'). */
  quantity?: number | undefined
  gateway: 'stripe' | 'razorpay'
}

// --- app only (not part of the server copy) ------------------------------------------------

/** "Use my own API keys" or "Use CallPilot cloud (account)". */
export type CloudMode = 'own-keys' | 'cloud'

/** What the app's windows know about the cloud account (no tokens). */
export interface CloudState {
  mode: CloudMode
  /** Server URL from Settings ('' = not set). */
  url: string
  signedIn: boolean
  email: string | null
  /** Latest credits from the server (updated with every response). */
  credits: Credits | null
  /** Last problem talking to the server, if any. */
  error: string | null
}
