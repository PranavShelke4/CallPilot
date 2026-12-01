/**
 * Groq and Cerebras: OpenAI-compatible Chat Completions APIs, through the official `openai`
 * SDK pointed at their base URL (from llmModels.ts), streaming.
 *   - text arrives as `choices[0].delta.content`; usage on the last chunk
 *     (`stream_options.include_usage`)
 *   - `reasoning_effort` for reasoning models (gpt-oss, qwen), from the model config
 *   - text only: neither provider documents image input on these models
 *   - SDK retries are off: LlmService retries uniformly across providers
 */
import OpenAI from 'openai'
import { LLM_CONFIG, modelInfo, supportsVision } from '@shared/llmModels'
import {
  kindForStatus,
  LlmError,
  parseRetryAfter,
  fullSystem,
  measureWarm,
  type LlmProvider,
  type LlmStreamRequest
} from '../types'
import { llmFetch } from '../http'
import type { ProviderOptions } from './anthropic'

export type CompatibleProviderId = 'groq' | 'cerebras'

function toLlmError(label: string, error: unknown): LlmError {
  if (error instanceof LlmError) return error
  if (error instanceof OpenAI.APIUserAbortError) return new LlmError('aborted', 'Request cancelled')
  if (error instanceof OpenAI.APIConnectionTimeoutError)
    return new LlmError('timeout', `${label} timed out`)
  if (error instanceof OpenAI.APIConnectionError)
    return new LlmError('network', `Couldn't reach ${label}`)
  if (error instanceof OpenAI.APIError) {
    const status = typeof error.status === 'number' ? error.status : undefined
    const kind = kindForStatus(status)
    const retryAfter = parseRetryAfter(error.headers?.get?.('retry-after') ?? null)
    // Provider text for a bad key can echo part of it: use our own message.
    const message =
      kind === 'auth'
        ? `${label} rejected the API key. Check it in Settings > Providers & Keys.`
        : `${label} error${status ? ` (HTTP ${status})` : ''}: ${error.message}`
    return new LlmError(kind, message, status, retryAfter)
  }
  if (error instanceof Error && error.name === 'AbortError')
    return new LlmError('aborted', 'Request cancelled')
  return new LlmError('network', error instanceof Error ? error.message : String(error))
}

export class OpenAiCompatibleProvider implements LlmProvider {
  private readonly client: OpenAI
  private readonly label: string

  constructor(
    private readonly id: CompatibleProviderId,
    apiKey: string,
    options: ProviderOptions = {}
  ) {
    const config = LLM_CONFIG[id]
    this.label = config.label
    this.client = new OpenAI({
      apiKey,
      maxRetries: 0,
      timeout: options.timeoutMs ?? 120_000,
      fetch: llmFetch,
      baseURL: options.baseURL ?? config.baseURL
    })
  }

  supportsVision(model: string): boolean {
    return supportsVision(this.id, model)
  }

  warm(model: string): Promise<number> {
    return measureWarm(this, model)
  }

  async listModels(): Promise<string[]> {
    try {
      const ids: string[] = []
      for await (const model of this.client.models.list()) ids.push(model.id)
      return ids
    } catch (error) {
      throw toLlmError(this.label, error)
    }
  }

  async *stream(req: LlmStreamRequest): AsyncIterable<string> {
    if (req.images?.length || req.documents?.length) {
      throw new LlmError('bad_request', `${this.label} models can't read images or PDFs.`)
    }
    const info = modelInfo(this.id, req.model)
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      // The stable prefix first (providers that cache prompts match on the prefix).
      { role: 'system', content: fullSystem(req) },
      ...req.messages.map((m) => ({ role: m.role, content: m.content }))
    ]
    try {
      const stream = await this.client.chat.completions.create(
        {
          model: req.model,
          messages,
          max_completion_tokens: req.maxTokens,
          stream: true,
          stream_options: { include_usage: true },
          // JSON mode: a valid JSON object (the prompt describes the shape).
          ...(req.json ? { response_format: { type: 'json_object' as const } } : {}),
          ...(info?.temperature !== false ? { temperature: req.temperature } : {}),
          ...(info?.effort ? { reasoning_effort: info.effort as OpenAI.ReasoningEffort } : {})
        },
        { signal: req.signal }
      )
      for await (const chunk of stream) {
        const text = chunk.choices[0]?.delta?.content
        if (text) yield text
        if (chunk.usage) {
          req.onUsage?.({
            inputTokens: chunk.usage.prompt_tokens,
            outputTokens: chunk.usage.completion_tokens,
            cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0
          })
        }
      }
      if (req.signal.aborted) throw new LlmError('aborted', 'Request cancelled')
    } catch (error) {
      throw toLlmError(this.label, error)
    }
  }
}
