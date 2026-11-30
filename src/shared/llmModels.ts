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
 * Update this file when providers release or retire models; the Settings list and the
 * vision fallback both read from it.
 */

export const LLM_PROVIDERS = ['anthropic', 'openai', 'gemini'] as const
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
  /** Used automatically when the selected model can't take an image that is attached. */
  visionModel: string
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
  /** answer: Assist · classify: a quick check such as question detection. */
  purpose: 'answer' | 'classify'
  /** Set when the vision fallback model was used instead of the selected one. */
  visionFallbackFrom?: string | undefined
  retries: number
  error?: string | undefined
}
