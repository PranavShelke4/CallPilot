/**
 * LLM providers and models: the ONE place model IDs live.
 *
 * Checked against each provider's docs on 2026-11-29:
 *   - Anthropic: Claude API model overview (claude-opus-5-5 is the default and current Opus;
 *     sampling parameters such as temperature return a 400 on these models)
 *   - OpenAI: developers.openai.com/api/docs/models ("All latest OpenAI models support text
 *     and image input"); gpt-4o / gpt-4.1 / gpt-5 / o3 are deprecated
 *   - Google: aistudio.google.com/docs/models ("Every general-purpose Gemini model accepts
 *     text, images..."); gemini-2.5-flash / -pro are deprecated (routed elsewhere Dec 1,
 *     2026); Gemini 4 and 3.6+ ignore temperature
 *   - Groq: console.groq.com/docs/models (checked 2026-12-01). Production: openai/gpt-oss-120b,
 *     openai/gpt-oss-20b, llama-3.3-70b-versatile, llama-3.1-8b-instant; none documented as
 *     taking images. OpenAI-compatible API at api.groq.com/openai/v1
 *   - Cerebras: inference-docs.cerebras.ai/models/overview (checked 2026-12-01). Shared
 *     inference: gpt-oss-120b, qwen-3.8-27b (other families are dedicated-only); text only.
 *     OpenAI-compatible API at api.cerebras.ai/v1
 *   - Perplexity (search): docs.perplexity.ai (checked 2026-12-01). Sonar moved to the Agent
 *     API (POST api.perplexity.ai/v1/agent) in July 2026; the search model is perplexity/sonar
 * Update this file when providers release or retire models; the Settings list, the vision
 * fallback and the provider registry (src/main/providers/registry.ts) all read from it.
 * Speech-to-text and search models are at the end of this file.
 */

export const LLM_PROVIDERS = ['anthropic', 'openai', 'gemini', 'groq', 'cerebras'] as const
export type LlmProviderId = (typeof LLM_PROVIDERS)[number]

export interface LlmModelInfo {
  id: string
  label: string
  /** Accepts image input. */
  vision: boolean
  /** Accepts a temperature parameter (sent only when true). */
  temperature: boolean
  /** Low-latency reasoning/thinking setting sent with assist requests, if any. */
  effort?: string
  /** Anthropic: enable the server-side refusal fallback (`fallbacks: "default"`). */
  refusalFallback?: boolean
  /** Shown in Settings. */
  note?: string
}

export interface LlmProviderConfig {
  label: string
  defaultModel: string
  /**
   * Used automatically when the selected model can't take an image that is attached; null =
   * this provider has no model that reads images.
   */
  visionModel: string | null
  /** OpenAI-compatible Chat Completions endpoint (Groq, Cerebras); unset = its own SDK. */
  baseURL?: string
  /** Small, fast model for quick checks (e.g. "is this a question?"). */
  fastModel: string
  models: LlmModelInfo[]
}

export const LLM_CONFIG: Record<LlmProviderId, LlmProviderConfig> = {
  anthropic: {
    label: 'Anthropic',
    defaultModel: 'claude-opus-5-5',
    visionModel: 'claude-opus-5-5',
    fastModel: 'claude-haiku-5-5',
    models: [
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        vision: true,
        temperature: false,
        effort: 'low',
        refusalFallback: true,
        note: 'Most capable Opus (default)'
      },
      {
        id: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        vision: true,
        temperature: false,
        effort: 'low',
        refusalFallback: true,
        note: 'Faster, everyday tasks'
      },
      {
        id: 'claude-haiku-5-5',
        label: 'Claude Haiku 5.5',
        vision: true,
        temperature: false,
        effort: 'low',
        note: 'Fastest and cheapest'
      },
      {
        id: 'claude-fable-5-2',
        label: 'Claude Fable 5.2',
        vision: true,
        temperature: false,
        effort: 'low',
        refusalFallback: true,
        note: 'Most capable, highest cost'
      }
    ]
  },
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-6.2-sol',
    visionModel: 'gpt-6.2-sol',
    fastModel: 'gpt-6-luna',
    models: [
      {
        id: 'gpt-6.2-sol',
        label: 'GPT-6.2 Sol',
        vision: true,
        temperature: false,
        effort: 'low',
        note: 'Everyday work (default)'
      },
      {
        id: 'gpt-6.2-astra',
        label: 'GPT-6.2 Astra',
        vision: true,
        temperature: false,
        effort: 'low',
        note: 'Flagship, complex reasoning'
      },
      {
        id: 'gpt-6.1-terra',
        label: 'GPT-6.1 Terra',
        vision: true,
        temperature: false,
        effort: 'none',
        note: 'Fast'
      },
      {
        id: 'gpt-6-luna',
        label: 'GPT-6 Luna',
        vision: true,
        temperature: false,
        effort: 'none',
        note: 'Cheapest, high volume'
      }
    ]
  },
  gemini: {
    label: 'Google Gemini',
    defaultModel: 'gemini-3.8-flash',
    visionModel: 'gemini-3.8-flash',
    fastModel: 'gemini-3.5-flash-lite',
    models: [
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        vision: true,
        temperature: false,
        effort: 'LOW',
        note: 'Stable, fast (default)'
      },
      {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite',
        vision: true,
        temperature: true,
        note: 'Fastest, lowest cost'
      },
      {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen',
        vision: true,
        temperature: false,
        effort: 'LOW',
        note: 'Gemini 4, fast'
      },
      {
        id: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        vision: true,
        temperature: false,
        effort: 'LOW',
        note: 'Gemini 4, Pro class'
      }
    ]
  },
  groq: {
    label: 'Groq',
    baseURL: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    visionModel: null,
    fastModel: 'llama-3.1-8b-instant',
    models: [
      {
        id: 'openai/gpt-oss-120b',
        label: 'GPT-OSS 120B',
        vision: false,
        temperature: true,
        effort: 'low',
        note: 'Best quality on Groq (default)'
      },
      {
        id: 'openai/gpt-oss-20b',
        label: 'GPT-OSS 20B',
        vision: false,
        temperature: true,
        effort: 'low',
        note: 'Faster, cheaper'
      },
      {
        id: 'llama-3.3-70b-versatile',
        label: 'Llama 3.3 70B',
        vision: false,
        temperature: true,
        note: 'No reasoning step'
      },
      {
        id: 'llama-3.1-8b-instant',
        label: 'Llama 3.1 8B Instant',
        vision: false,
        temperature: true,
        note: 'Fastest, quick checks'
      }
    ]
  },
  cerebras: {
    label: 'Cerebras',
    baseURL: 'https://api.cerebras.ai/v1',
    defaultModel: 'gpt-oss-120b',
    visionModel: null,
    fastModel: 'gpt-oss-120b',
    models: [
      {
        id: 'gpt-oss-120b',
        label: 'GPT-OSS 120B',
        vision: false,
        temperature: true,
        effort: 'low',
        note: 'Very fast (default)'
      },
      {
        id: 'qwen-3.8-27b',
        label: 'Qwen 3.8 27B',
        vision: false,
        temperature: true,
        effort: 'low',
        note: 'Reasoning model'
      }
    ]
  }
}

export function modelInfo(provider: LlmProviderId, model: string): LlmModelInfo | undefined {
  return LLM_CONFIG[provider].models.find((m) => m.id === model)
}

/** Models not in the config (e.g. picked from a live model list) are assumed text-only. */
export function supportsVision(provider: LlmProviderId, model: string): boolean {
  return modelInfo(provider, model)?.vision ?? false
}

/** The model to use for a provider, given the saved setting ('' or unknown = default). */
export function effectiveModel(provider: LlmProviderId, saved: string): string {
  return saved || LLM_CONFIG[provider].defaultModel
}

/** llm:listModels result: model ids the provider's API offers to this key. */
export type LlmModelList = { ok: true; models: string[] } | { ok: false; error: string }

/**
 * Embedding models for document retrieval (checked 2026-11-29: OpenAI's text-embedding-3-small
 * is current and not deprecated; Google's current model is gemini-embedding-2, GA April 2026).
 * Anthropic has no embedding API, so Claude users embed with OpenAI or Gemini.
 */
export const EMBEDDING_PROVIDERS = ['openai', 'gemini'] as const
export type EmbeddingProviderId = (typeof EMBEDDING_PROVIDERS)[number]

export const EMBEDDING_CONFIG: Record<
  EmbeddingProviderId,
  { label: string; defaultModel: string; models: { id: string; label: string }[] }
> = {
  openai: {
    label: 'OpenAI',
    defaultModel: 'text-embedding-3-small',
    models: [
      { id: 'text-embedding-3-small', label: 'text-embedding-3-small (fast, cheap)' },
      { id: 'text-embedding-3-large', label: 'text-embedding-3-large (more accurate)' }
    ]
  },
  gemini: {
    label: 'Google Gemini',
    defaultModel: 'gemini-embedding-2',
    models: [
      { id: 'gemini-embedding-2', label: 'gemini-embedding-2' },
      { id: 'gemini-embedding-001', label: 'gemini-embedding-001 (text only)' }
    ]
  }
}

export function effectiveEmbeddingModel(provider: EmbeddingProviderId, saved: string): string {
  return saved || EMBEDDING_CONFIG[provider].defaultModel
}

/** One entry of the per-session usage log. */
/** The two model lanes: quality (answers) and fast (drafts, quick checks). */
export type LlmLane = 'quality' | 'fast'

export interface LlmUsageEntry {
  id: string
  provider: LlmProviderId
  model: string
  startedAt: number
  durationMs: number
  inputTokens: number
  outputTokens: number
  /** True when the provider reported no usage and the counts are estimates. */
  estimated: boolean
  status: 'ok' | 'error' | 'cancelled'
  /** answer: Assist · classify: a quick check such as question detection · warmup: warm(). */
  purpose: 'answer' | 'classify' | 'warmup'
  /** Time from sending the request to its first token (ms), when one arrived. */
  ttftMs?: number | undefined
  /** Input tokens read from the provider's prompt cache, when it reports them. */
  cachedInputTokens?: number | undefined
  /** Set when the other lane answered because this lane timed out or failed (provider/model). */
  failoverFrom?: string | undefined
  /** Set when the vision fallback model was used instead of the selected one. */
  visionFallbackFrom?: string | undefined
  retries: number
  error?: string | undefined
}

// --- Speech-to-text models ------------------------------------------------------------------

/**
 * The streaming model each speech-to-text provider uses (checked 2026-11-29 with each
 * provider's docs). The providers in src/main/stt read their model from here.
 */
export const STT_MODELS = {
  deepgram: { id: 'nova-3', label: 'Nova-3' },
  'deepgram-flux': {
    id: 'flux-general-en',
    multilingualId: 'flux-general-multi',
    label: 'Flux, turn detection'
  },
  assemblyai: {
    id: 'assemblyai-stt-3-7-realtime',
    label: 'Universal-Streaming (stt-3.7 realtime)'
  },
  speechmatics: { id: 'enhanced', label: 'Real-time (enhanced)', multilingualId: 'melia-1' },
  openai: { id: 'gpt-live-transcribe', label: 'gpt-live-transcribe' }
} as const

// --- Web search -----------------------------------------------------------------------------

export const SEARCH_PROVIDERS = ['openai', 'gemini', 'perplexity'] as const
export type SearchProviderId = (typeof SEARCH_PROVIDERS)[number]

/** How each provider searches the web (for answers that need fresh facts). */
export const SEARCH_CONFIG: Record<
  SearchProviderId,
  { label: string; model: string; method: string }
> = {
  openai: { label: 'OpenAI', model: 'gpt-6.1-terra', method: 'Responses API web_search tool' },
  gemini: {
    label: 'Google Gemini',
    model: 'gemini-3.8-flash',
    method: 'Grounding with Google Search'
  },
  perplexity: {
    label: 'Perplexity',
    model: 'perplexity/sonar',
    method: 'Agent API (api.perplexity.ai/v1/agent)'
  }
}
