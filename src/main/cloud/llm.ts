/** Answers through CallPilot cloud: the server calls the provider with its own keys. */
import { LLM_CONFIG, supportsVision, type LlmProviderId } from '@shared/llmModels'
import {
  fullSystem,
  LlmError,
  measureWarm,
  type LlmProvider,
  type LlmStreamRequest
} from '../llm/types'
import type { CloudLlmProvider as CloudProvider } from '@shared/cloud'
import { CloudError, type CloudClient } from './client'

function toLlmError(error: unknown, aborted: boolean): LlmError {
  if (error instanceof LlmError) return error
  if (aborted || (error instanceof Error && error.name === 'AbortError'))
    return new LlmError('aborted', 'Request cancelled')
  if (error instanceof CloudError) {
    const s = error.status
    const kind =
      s === 401 || s === 402
        ? 'auth'
        : s === 429
          ? 'rate_limit'
          : s >= 500 || s === 0
            ? 'server'
            : 'bad_request'
    return new LlmError(kind, error.message, s || undefined)
  }
  return new LlmError(
    'network',
    `Couldn't reach CallPilot cloud: ${error instanceof Error ? error.message : String(error)}`
  )
}

const CLOUD_PROVIDERS: readonly string[] = ['anthropic', 'openai', 'gemini']

function isCloudProvider(id: LlmProviderId): id is LlmProviderId & CloudProvider {
  return CLOUD_PROVIDERS.includes(id)
}

export class CloudLlmProvider implements LlmProvider {
  constructor(
    private readonly client: CloudClient,
    private readonly provider: LlmProviderId
  ) {}

  supportsVision(model: string): boolean {
    return supportsVision(this.provider, model)
  }

  /** The CallPilot server's connection to the provider is warmed by the same tiny request. */
  warm(model: string): Promise<number> {
    return measureWarm(this, model)
  }

  async listModels(): Promise<string[]> {
    return LLM_CONFIG[this.provider].models.map((m) => m.id)
  }

  async *stream(req: LlmStreamRequest): AsyncIterable<string> {
    const provider = this.provider
    if (!isCloudProvider(provider)) {
      throw new LlmError(
        'bad_request',
        `${LLM_CONFIG[provider].label} isn't available on CallPilot cloud. Use your own key (Settings > Account) or pick Anthropic, OpenAI or Gemini.`
      )
    }
    try {
      for await (const chunk of this.client.streamLlm(
        {
          provider,
          model: req.model,
          system: fullSystem(req),
          messages: req.messages,
          ...(req.images?.length ? { images: req.images.map((b) => b.toString('base64')) } : {}),
          ...(req.documents?.length
            ? {
                documents: req.documents.map((d) => ({
                  name: d.name,
                  data: d.data.toString('base64')
                }))
              }
            : {}),
          temperature: req.temperature,
          maxTokens: req.maxTokens
        },
        req.signal
      )) {
        if (chunk.text) yield chunk.text
        if (chunk.usage) req.onUsage?.(chunk.usage)
      }
      if (req.signal.aborted) throw new LlmError('aborted', 'Request cancelled')
    } catch (error) {
      throw toLlmError(error, req.signal.aborted)
    }
  }
}
