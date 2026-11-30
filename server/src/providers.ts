/**
 * Calls to the AI providers with the server's keys: streaming answers, embeddings, and
 * short-lived speech-to-text tokens. Kept behind an interface so tests can fake them.
 */
import Anthropic from '@anthropic-ai/sdk'
import { GoogleGenAI, type Content, type Part } from '@google/genai'
import OpenAI from 'openai'
import type { Config } from './config.js'
import type {
  CloudLlmProvider,
  CloudSttProvider,
  LlmStreamBody,
  SttTokenResponse
} from './contract.js'

/** Models the cloud serves (the same list as the app's src/shared/llmModels.ts). */
export const ALLOWED_MODELS: Record<CloudLlmProvider, string[]> = {
  anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
  openai: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna'],
  gemini: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-4-carbon']
}
export const ALLOWED_EMBEDDING_MODELS: Record<'openai' | 'gemini', string[]> = {
  openai: ['text-embedding-3-small', 'text-embedding-3-large'],
  gemini: ['gemini-embedding-2', 'gemini-embedding-001']
}
/** Models that accept a temperature (the rest reject or ignore it). */
const TEMPERATURE_MODELS = new Set(['gemini-3.5-flash-lite'])

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status = 502
  ) {
    super(message)
  }
}

export interface LlmChunk {
  text?: string
  usage?: { inputTokens: number; outputTokens: number }
}

export interface Providers {
  streamLlm(body: LlmStreamBody, signal: AbortSignal): AsyncIterable<LlmChunk>
  embed(
    provider: 'openai' | 'gemini',
    model: string,
    texts: string[],
    purpose: 'document' | 'query'
  ): Promise<Float32Array[]>
  /** A short-lived token for the provider, or null when it has none (use the proxy). */
  sttToken(provider: CloudSttProvider): Promise<Extract<SttTokenResponse, { kind: 'token' }> | null>
  /** Server key for the WebSocket proxy. */
  sttKey(provider: CloudSttProvider): string | null
}

function mime(b: Buffer): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif'
  if (b[0] === 0x52 && b[8] === 0x57) return 'image/webp'
  return 'image/jpeg'
}

export function createProviders(config: Config): Providers {
  const need = (key: string | undefined, name: string): string => {
    if (!key) throw new ProviderError(`${name} isn't configured on the server`, 503)
    return key
  }

  async function* anthropic(body: LlmStreamBody, signal: AbortSignal): AsyncIterable<LlmChunk> {
    const client = new Anthropic({
      apiKey: need(config.ANTHROPIC_API_KEY, 'Anthropic'),
      maxRetries: 1,
      ...(config.ANTHROPIC_BASE_URL ? { baseURL: config.ANTHROPIC_BASE_URL } : {})
    })
    const messages: Anthropic.MessageParam[] = body.messages.map((m) => ({
      role: m.role,
      content: m.content
    }))
    const last = messages.findLastIndex((m) => m.role === 'user')
    if (last >= 0 && (body.images?.length || body.documents?.length)) {
      messages[last] = {
        role: 'user',
        content: [
          ...(body.documents ?? []).map((d): Anthropic.DocumentBlockParam => ({
            type: 'document',
            title: d.name,
            source: { type: 'base64', media_type: 'application/pdf', data: d.data }
          })),
          ...(body.images ?? []).map((data): Anthropic.ImageBlockParam => ({
            type: 'image',
            source: {
              type: 'base64',
              media_type: mime(Buffer.from(data.slice(0, 32), 'base64')) as 'image/png',
              data
            }
          })),
          { type: 'text', text: body.messages[last]!.content }
        ]
      }
    }
    const stream = client.messages.stream(
      { model: body.model, max_tokens: body.maxTokens, system: body.system, messages },
      { signal }
    )
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta')
        yield { text: event.delta.text }
    }
    const final = await stream.finalMessage()
    yield {
      usage: { inputTokens: final.usage.input_tokens, outputTokens: final.usage.output_tokens }
    }
  }

  async function* openai(body: LlmStreamBody, signal: AbortSignal): AsyncIterable<LlmChunk> {
    const client = new OpenAI({
      apiKey: need(config.OPENAI_API_KEY, 'OpenAI'),
      maxRetries: 1,
      ...(config.OPENAI_BASE_URL ? { baseURL: config.OPENAI_BASE_URL } : {})
    })
    const last = body.messages.map((m) => m.role).lastIndexOf('user')
    const input: OpenAI.Responses.ResponseInputItem[] = body.messages.map((m, i) =>
      i === last && (body.images?.length || body.documents?.length)
        ? {
            role: 'user',
            content: [
              ...(body.documents ?? []).map((d): OpenAI.Responses.ResponseInputFile => ({
                type: 'input_file',
                filename: d.name,
                file_data: `data:application/pdf;base64,${d.data}`
              })),
              ...(body.images ?? []).map((data): OpenAI.Responses.ResponseInputImage => ({
                type: 'input_image',
                image_url: `data:${mime(Buffer.from(data.slice(0, 32), 'base64'))};base64,${data}`,
                detail: 'auto'
              })),
              { type: 'input_text', text: m.content }
            ]
          }
        : { role: m.role, content: m.content }
    )
    const stream = await client.responses.create(
      {
        model: body.model,
        instructions: body.system,
        input,
        max_output_tokens: body.maxTokens,
        stream: true
      },
      { signal }
    )
    for await (const event of stream) {
      if (event.type === 'response.output_text.delta') yield { text: event.delta }
      else if (event.type === 'response.completed' && event.response.usage) {
        yield {
          usage: {
            inputTokens: event.response.usage.input_tokens,
            outputTokens: event.response.usage.output_tokens
          }
        }
      }
    }
  }

  async function* gemini(body: LlmStreamBody, signal: AbortSignal): AsyncIterable<LlmChunk> {
    const ai = new GoogleGenAI({ apiKey: need(config.GEMINI_API_KEY, 'Gemini') })
    const last = body.messages.map((m) => m.role).lastIndexOf('user')
    const contents: Content[] = body.messages.map((m, i) => {
      const parts: Part[] = []
      if (i === last) {
        for (const d of body.documents ?? [])
          parts.push({ inlineData: { mimeType: 'application/pdf', data: d.data } })
        for (const data of body.images ?? [])
          parts.push({
            inlineData: { mimeType: mime(Buffer.from(data.slice(0, 32), 'base64')), data }
          })
      }
      parts.push({ text: m.content })
      return { role: m.role === 'assistant' ? 'model' : 'user', parts }
    })
    const stream = await ai.models.generateContentStream({
      model: body.model,
      contents,
      config: {
        systemInstruction: body.system,
        maxOutputTokens: body.maxTokens,
        abortSignal: signal,
        ...(TEMPERATURE_MODELS.has(body.model) ? { temperature: body.temperature } : {})
      }
    })
    let usage: LlmChunk['usage']
    for await (const chunk of stream) {
      if (chunk.text) yield { text: chunk.text }
      const meta = chunk.usageMetadata
      if (meta)
        usage = {
          inputTokens: meta.promptTokenCount ?? 0,
          outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0)
        }
    }
    if (usage) yield { usage }
  }

  const json = async (res: Response, name: string): Promise<Record<string, unknown>> => {
    if (!res.ok) throw new ProviderError(`${name} token request failed (HTTP ${res.status})`)
    return (await res.json()) as Record<string, unknown>
  }
  const expires = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString()

  return {
    streamLlm(body, signal) {
      if (body.provider === 'anthropic') return anthropic(body, signal)
      if (body.provider === 'openai') return openai(body, signal)
      return gemini(body, signal)
    },

    async embed(provider, model, texts, purpose) {
      if (provider === 'openai') {
        const client = new OpenAI({
          apiKey: need(config.OPENAI_API_KEY, 'OpenAI'),
          maxRetries: 1,
          ...(config.OPENAI_BASE_URL ? { baseURL: config.OPENAI_BASE_URL } : {})
        })
        const result = await client.embeddings.create({ model, input: texts })
        return [...result.data]
          .sort((a, b) => a.index - b.index)
          .map((d) => Float32Array.from(d.embedding))
      }
      const ai = new GoogleGenAI({ apiKey: need(config.GEMINI_API_KEY, 'Gemini') })
      const result = await ai.models.embedContent({
        model,
        contents: texts,
        config: { taskType: purpose === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT' }
      })
      return (result.embeddings ?? []).map((e) => Float32Array.from(e.values ?? []))
    },

    async sttToken(provider) {
      if (provider === 'deepgram') {
        // https://developers.deepgram.com/reference/auth/tokens/grant (JWT, used as Bearer)
        const res = await fetch('https://api.deepgram.com/v1/auth/grant', {
          method: 'POST',
          headers: {
            Authorization: `Token ${need(config.DEEPGRAM_API_KEY, 'Deepgram')}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ ttl_seconds: 60 })
        })
        const data = await json(res, 'Deepgram')
        return {
          kind: 'token',
          provider,
          token: String(data['access_token']),
          auth: 'bearer',
          expiresAt: expires(Number(data['expires_in'] ?? 60))
        }
      }
      if (provider === 'assemblyai') {
        // https://www.assemblyai.com/docs/temporary-tokens (passed as ?token= on the WebSocket)
        const res = await fetch('https://token.assemblyai.com/v1/token', {
          method: 'POST',
          headers: {
            Authorization: need(config.ASSEMBLYAI_API_KEY, 'AssemblyAI'),
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ product: 'streaming', expires_in_seconds: 60 })
        })
        const data = await json(res, 'AssemblyAI')
        return {
          kind: 'token',
          provider,
          token: String(data['token']),
          auth: 'query',
          expiresAt: expires(60)
        }
      }
      if (provider === 'openai') {
        // Realtime ephemeral client secret (ek_…, one minute), used as Bearer.
        const res = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${need(config.OPENAI_API_KEY, 'OpenAI')}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ session: { type: 'transcription' } })
        })
        const data = await json(res, 'OpenAI')
        return {
          kind: 'token',
          provider,
          token: String(data['value']),
          auth: 'bearer',
          expiresAt: expires(60)
        }
      }
      return null // Speechmatics: through the proxy
    },

    sttKey(provider) {
      return (
        {
          deepgram: config.DEEPGRAM_API_KEY,
          assemblyai: config.ASSEMBLYAI_API_KEY,
          speechmatics: config.SPEECHMATICS_API_KEY,
          openai: config.OPENAI_API_KEY
        }[provider] ?? null
      )
    }
  }
}
