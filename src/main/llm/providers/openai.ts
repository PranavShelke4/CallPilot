/**
 * OpenAI via the official `openai` SDK, Responses API (recommended over Chat
 * Completions for new apps), streaming.
 *   - text arrives as `response.output_text.delta`; usage on `response.completed`
 *   - images: `input_image` parts with a data URL
 *   - temperature only for models that accept it (see llmModels.ts); reasoning effort low
 *   - SDK retries are off: LlmService retries uniformly across providers
 */
import OpenAI from 'openai'
import { modelInfo, supportsVision } from '@shared/llmModels'
import {
  imageMimeType,
  kindForStatus,
  LlmError,
  parseRetryAfter,
  type LlmProvider,
  type LlmStreamRequest
} from '../types'
import type { ProviderOptions } from './anthropic'

function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error
  if (error instanceof OpenAI.APIUserAbortError) return new LlmError('aborted', 'Request cancelled')
  if (error instanceof OpenAI.APIConnectionTimeoutError)
    return new LlmError('timeout', 'OpenAI timed out')
  if (error instanceof OpenAI.APIConnectionError)
    return new LlmError('network', "Couldn't reach OpenAI")
  if (error instanceof OpenAI.APIError) {
    const status = typeof error.status === 'number' ? error.status : undefined
    const kind = kindForStatus(status)
    const retryAfter = parseRetryAfter(error.headers?.get?.('retry-after') ?? null)
    // OpenAI's text for a bad key echoes part of the key: use our own message.
    const message =
      kind === 'auth'
        ? 'OpenAI rejected the API key. Check it in Settings > API keys.'
        : `OpenAI error${status ? ` (HTTP ${status})` : ''}: ${error.message}`
    return new LlmError(kind, message, status, retryAfter)
  }
  if (error instanceof Error && error.name === 'AbortError')
    return new LlmError('aborted', 'Request cancelled')
  return new LlmError('network', error instanceof Error ? error.message : String(error))
}

export class OpenAiProvider implements LlmProvider {
  private readonly client: OpenAI

  constructor(apiKey: string, options: ProviderOptions = {}) {
    this.client = new OpenAI({
      apiKey,
      maxRetries: 0,
      timeout: options.timeoutMs ?? 120_000,
      ...(options.baseURL ? { baseURL: options.baseURL } : {})
    })
  }

  supportsVision(model: string): boolean {
    return supportsVision('openai', model)
  }

  async listModels(): Promise<string[]> {
    try {
      const ids: string[] = []
      for await (const model of this.client.models.list()) ids.push(model.id)
      return ids
    } catch (error) {
      throw toLlmError(error)
    }
  }

  async *stream(req: LlmStreamRequest): AsyncIterable<string> {
    const info = modelInfo('openai', req.model)
    const lastUser = req.messages.map((m) => m.role).lastIndexOf('user')
    const input: OpenAI.Responses.ResponseInputItem[] = req.messages.map((m, i) => {
      if (i === lastUser && (req.images?.length || req.documents?.length)) {
        return {
          role: 'user',
          content: [
            ...(req.documents ?? []).map((doc): OpenAI.Responses.ResponseInputFile => ({
              type: 'input_file',
              filename: doc.name,
              file_data: `data:application/pdf;base64,${doc.data.toString('base64')}`
            })),
            ...(req.images ?? []).map((img): OpenAI.Responses.ResponseInputImage => ({
              type: 'input_image',
              image_url: `data:${imageMimeType(img)};base64,${img.toString('base64')}`,
              detail: 'auto'
            })),
            { type: 'input_text', text: m.content }
          ]
        }
      }
      return { role: m.role, content: m.content }
    })

    try {
      const stream = await this.client.responses.create(
        {
          model: req.model,
          instructions: req.system,
          input,
          max_output_tokens: req.maxTokens,
          stream: true,
          ...(info?.temperature ? { temperature: req.temperature } : {}),
          ...(info?.effort ? { reasoning: { effort: info.effort as OpenAI.ReasoningEffort } } : {})
        },
        { signal: req.signal }
      )
      for await (const event of stream) {
        if (event.type === 'response.output_text.delta') {
          yield event.delta
        } else if (event.type === 'response.completed') {
          const usage = event.response.usage
          if (usage)
            req.onUsage?.({ inputTokens: usage.input_tokens, outputTokens: usage.output_tokens })
        } else if (event.type === 'error') {
          throw new LlmError('server', `OpenAI: ${event.message}`)
        }
      }
      // The SDK can end the stream quietly on abort: surface it as a cancellation.
      if (req.signal.aborted) throw new LlmError('aborted', 'Request cancelled')
    } catch (error) {
      throw toLlmError(error)
    }
  }
}
