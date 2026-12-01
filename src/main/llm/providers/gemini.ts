/**
 * Google Gemini via the official @google/genai SDK, generateContentStream.
 *   - system instruction in config.systemInstruction; roles "user" / "model"
 *   - images as inlineData parts (base64)
 *   - Gemini 4 and 3.6+ ignore temperature: sent only for models that accept it
 *   - thinkingConfig.thinkingLevel LOW where configured, for latency
 *   - cancellation: config.abortSignal (client-side only: Google still bills a cancelled
 *     request); SDK retries off (httpOptions.retryOptions.attempts = 1): LlmService retries
 */
import { ApiError, GoogleGenAI, ThinkingLevel, type Content, type Part } from '@google/genai'
import { modelInfo, supportsVision } from '@shared/llmModels'
import {
  imageMimeType,
  kindForStatus,
  LlmError,
  fullSystem,
  measureWarm,
  type LlmProvider,
  type LlmUsage,
  type LlmStreamRequest
} from '../types'
import { llmFetch } from '../http'
import type { ProviderOptions } from './anthropic'

function toLlmError(error: unknown, aborted: boolean): LlmError {
  if (error instanceof LlmError) return error
  if (aborted || (error instanceof Error && error.name === 'AbortError')) {
    return new LlmError('aborted', 'Request cancelled')
  }
  if (error instanceof ApiError) {
    const kind = kindForStatus(error.status)
    const message =
      kind === 'auth' || /api key not valid|API_KEY_INVALID/i.test(error.message)
        ? 'Google rejected the API key. Check it in Settings > API keys.'
        : `Gemini error (HTTP ${error.status}): ${error.message}`
    return new LlmError(
      /API_KEY_INVALID/i.test(error.message) ? 'auth' : kind,
      message,
      error.status
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/timed? ?out/i.test(message)) return new LlmError('timeout', 'Gemini timed out')
  return new LlmError('network', `Couldn't reach Gemini: ${message}`)
}

export class GeminiProvider implements LlmProvider {
  private readonly ai: GoogleGenAI

  constructor(apiKey: string, options: ProviderOptions = {}) {
    this.ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: options.timeoutMs ?? 120_000,
        retryOptions: { attempts: 1 },
        fetch: llmFetch,
        ...(options.baseURL ? { baseUrl: options.baseURL } : {})
      }
    })
  }

  supportsVision(model: string): boolean {
    return supportsVision('gemini', model)
  }

  warm(model: string): Promise<number> {
    return measureWarm(this, model)
  }

  async listModels(): Promise<string[]> {
    try {
      const ids: string[] = []
      const pager = await this.ai.models.list({ config: { pageSize: 100 } })
      for await (const model of pager) {
        if (!model.name) continue
        if (model.supportedActions && !model.supportedActions.includes('generateContent')) continue
        ids.push(model.name.replace(/^models\//, ''))
      }
      return ids
    } catch (error) {
      throw toLlmError(error, false)
    }
  }

  async *stream(req: LlmStreamRequest): AsyncIterable<string> {
    const info = modelInfo('gemini', req.model)
    const lastUser = req.messages.map((m) => m.role).lastIndexOf('user')
    const contents: Content[] = req.messages.map((m, i) => {
      const parts: Part[] = []
      if (i === lastUser) {
        for (const doc of req.documents ?? []) {
          parts.push({
            inlineData: { mimeType: 'application/pdf', data: doc.data.toString('base64') }
          })
        }
        for (const img of req.images ?? []) {
          parts.push({ inlineData: { mimeType: imageMimeType(img), data: img.toString('base64') } })
        }
      }
      parts.push({ text: m.content })
      return { role: m.role === 'assistant' ? 'model' : 'user', parts }
    })

    let usage: LlmUsage | null = null
    try {
      const stream = await this.ai.models.generateContentStream({
        model: req.model,
        contents,
        config: {
          // The stable prefix first: Gemini caches a repeated prefix implicitly.
          systemInstruction: fullSystem(req),
          maxOutputTokens: req.maxTokens,
          // JSON mode: a valid JSON object (the prompt describes the shape).
          ...(req.json ? { responseMimeType: 'application/json' } : {}),
          abortSignal: req.signal,
          ...(info?.temperature ? { temperature: req.temperature } : {}),
          ...(info?.effort
            ? { thinkingConfig: { thinkingLevel: info.effort as ThinkingLevel } }
            : {})
        }
      })
      for await (const chunk of stream) {
        const text = chunk.text
        if (text) yield text
        const meta = chunk.usageMetadata
        if (meta) {
          usage = {
            inputTokens: meta.promptTokenCount ?? 0,
            outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
            cachedInputTokens: meta.cachedContentTokenCount ?? 0
          }
        }
      }
      if (req.signal.aborted) throw new LlmError('aborted', 'Request cancelled')
      if (usage) req.onUsage?.(usage)
    } catch (error) {
      throw toLlmError(error, req.signal.aborted)
    }
  }
}

export { ThinkingLevel }
