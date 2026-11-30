/**
 * Anthropic (Claude) via the official @anthropic-ai/sdk, streaming.
 *   - current Claude models reject sampling parameters: temperature is never sent
 *   - output_config.effort keeps answers fast for live assistance
 *   - the server-side refusal fallback (`fallbacks: "default"`, beta
 *     server-side-fallback-2026-07-01) is on for models that support it: if the model
 *     declines, the API retries the same request on a fallback model in the same call
 *   - SDK retries are off: LlmService retries uniformly across providers
 */
import Anthropic from '@anthropic-ai/sdk'
import { LLM_CONFIG, modelInfo, supportsVision } from '@shared/llmModels'
import {
  imageMimeType,
  kindForStatus,
  LlmError,
  parseRetryAfter,
  type LlmProvider,
  type LlmStreamRequest
} from '../types'

export interface ProviderOptions {
  baseURL?: string
  timeoutMs?: number
}

function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error
  if (error instanceof Anthropic.APIUserAbortError)
    return new LlmError('aborted', 'Request cancelled')
  if (error instanceof Anthropic.APIConnectionTimeoutError)
    return new LlmError('timeout', 'Anthropic timed out')
  if (error instanceof Anthropic.APIConnectionError)
    return new LlmError('network', "Couldn't reach Anthropic")
  if (error instanceof Anthropic.APIError) {
    const status = typeof error.status === 'number' ? error.status : undefined
    const kind = kindForStatus(status)
    const retryAfter = parseRetryAfter(error.headers?.get?.('retry-after') ?? null)
    const message =
      kind === 'auth'
        ? 'Anthropic rejected the API key. Check it in Settings > API keys.'
        : `Anthropic error${status ? ` (HTTP ${status})` : ''}: ${error.message}`
    return new LlmError(kind, message, status, retryAfter)
  }
  if (error instanceof Error && error.name === 'AbortError')
    return new LlmError('aborted', 'Request cancelled')
  return new LlmError('network', error instanceof Error ? error.message : String(error))
}

export class AnthropicProvider implements LlmProvider {
  private readonly client: Anthropic

  constructor(apiKey: string, options: ProviderOptions = {}) {
    this.client = new Anthropic({
      apiKey,
      authToken: null, // never fall back to ANTHROPIC_AUTH_TOKEN from the environment
      maxRetries: 0,
      timeout: options.timeoutMs ?? 120_000,
      ...(options.baseURL ? { baseURL: options.baseURL } : {})
    })
  }

  supportsVision(model: string): boolean {
    return supportsVision('anthropic', model)
  }

  async listModels(): Promise<string[]> {
    try {
      const ids: string[] = []
      for await (const model of this.client.models.list({ limit: 100 })) ids.push(model.id)
      return ids
    } catch (error) {
      throw toLlmError(error)
    }
  }

  async *stream(req: LlmStreamRequest): AsyncIterable<string> {
    const info = modelInfo('anthropic', req.model)
    const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => ({
      role: m.role,
      content: m.content
    }))
    // Documents and images go on the last user message, before its text.
    if (req.images?.length || req.documents?.length) {
      const lastUser = messages.findLastIndex((m) => m.role === 'user')
      const target = messages[lastUser]
      if (target) {
        target.content = [
          ...(req.documents ?? []).map((doc): Anthropic.Beta.BetaRequestDocumentBlock => ({
            type: 'document',
            title: doc.name,
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: doc.data.toString('base64')
            }
          })),
          ...(req.images ?? []).map((img): Anthropic.Beta.BetaImageBlockParam => ({
            type: 'image',
            source: { type: 'base64', media_type: imageMimeType(img), data: img.toString('base64') }
          })),
          { type: 'text', text: typeof target.content === 'string' ? target.content : '' }
        ]
      }
    }

    let stream: ReturnType<typeof this.client.beta.messages.stream>
    try {
      stream = this.client.beta.messages.stream(
        {
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages,
          ...(info?.effort ? { output_config: { effort: info.effort as 'low' } } : {}),
          ...(info?.refusalFallback
            ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
            : {})
        },
        { signal: req.signal }
      )
    } catch (error) {
      throw toLlmError(error)
    }

    try {
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield event.delta.text
        }
      }
      if (req.signal.aborted) throw new LlmError('aborted', 'Request cancelled')
      const final = await stream.finalMessage()
      req.onUsage?.({
        inputTokens: final.usage.input_tokens,
        outputTokens: final.usage.output_tokens
      })
      if (final.stop_reason === 'refusal') {
        throw new LlmError('refused', 'Claude declined to answer this request.')
      }
    } catch (error) {
      throw toLlmError(error)
    }
  }
}

export const ANTHROPIC_DEFAULT_MODEL = LLM_CONFIG.anthropic.defaultModel
