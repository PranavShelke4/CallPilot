/**
 * Calls to the AI providers with the server's keys: streaming answers, embeddings, web search
 * and short-lived speech-to-text tokens. Kept behind an interface so tests can fake them.
 *
 * Speed: each SDK client is created once and reused, and every call goes through one
 * keep-alive connection pool (useKeepAliveAgent). warm() touches each configured provider's
 * host so its TLS connection is already open when a request arrives.
 */
import Anthropic from '@anthropic-ai/sdk'
import { GoogleGenAI, type Content, type Part } from '@google/genai'
import OpenAI from 'openai'
import { Agent, setGlobalDispatcher } from 'undici'
import type { Config } from './config.js'
import type {
  CloudLlmProvider,
  CloudSearchProvider,
  CloudSttProvider,
  LlmStreamBody,
  SearchResponse,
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
/** The search model per provider (the same as the app's SEARCH_CONFIG in src/shared/llmModels.ts). */
export const SEARCH_MODELS: Record<CloudSearchProvider, string> = {
  openai: 'gpt-6.1-terra',
  gemini: 'gemini-3.8-flash',
  perplexity: 'perplexity/sonar'
}
const SEARCH_INSTRUCTIONS =
  'Search the web and answer in at most 120 words, plainly, with the most recent facts. ' +
  'If the results do not answer the question, say so.'
const SEARCH_MAX_TOKENS = 800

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

export type SearchResult = Omit<SearchResponse, 'sources'> & {
  sources: SearchResponse['sources']
  /** Tokens used (in + out), when the provider reports them. */
  tokens: number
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
  search?(
    provider: CloudSearchProvider,
    query: string,
    maxSources: number,
    signal: AbortSignal
  ): Promise<SearchResult>
  /** Opens (or keeps open) a connection to each configured provider. Returns the hosts. */
  warm?(): Promise<string[]>
}

/**
 * One connection pool for every outgoing request (the SDKs use the global fetch). Idle
 * connections stay open for up to a minute, or as long as the provider allows, so a request
 * doesn't pay a new TCP + TLS handshake (~50-150 ms from India to US hosts).
 */
export function useKeepAliveAgent(): void {
  setGlobalDispatcher(
    new Agent({
      keepAliveTimeout: 60_000,
      keepAliveMaxTimeout: 300_000,
      connect: { timeout: 10_000 }
    })
  )
}

/** Unique, deduplicated sources (first title wins), at most `max`. */
export function cleanSources(
  list: { title?: string | null | undefined; url?: string | null | undefined }[],
  max: number
): SearchResponse['sources'] {
  const seen = new Set<string>()
  const out: SearchResponse['sources'] = []
  for (const s of list) {
    const url = s.url?.trim()
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    out.push({ title: s.title?.trim() || new URL(url).hostname, url })
    if (out.length >= max) break
  }
  return out
}

/** Perplexity's Agent API reply (Responses-style; read defensively). */
export function parsePerplexity(
  data: unknown,
  max: number
): Omit<SearchResult, 'provider' | 'model'> {
  const d = (data ?? {}) as Record<string, unknown>
  const output = Array.isArray(d['output']) ? (d['output'] as Record<string, unknown>[]) : []
  const texts: string[] = []
  const found: { title?: string; url?: string }[] = []
  for (const item of output) {
    const content = Array.isArray(item['content'])
      ? (item['content'] as Record<string, unknown>[])
      : []
    for (const c of content) {
      if (typeof c['text'] === 'string') texts.push(c['text'])
      for (const a of Array.isArray(c['annotations'])
        ? (c['annotations'] as Record<string, unknown>[])
        : [])
        found.push({ title: a['title'] as string, url: a['url'] as string })
    }
    for (const r of Array.isArray(item['results'])
      ? (item['results'] as Record<string, unknown>[])
      : [])
      found.push({ title: r['title'] as string, url: r['url'] as string })
  }
  for (const r of Array.isArray(d['search_results'])
    ? (d['search_results'] as Record<string, unknown>[])
    : [])
    found.push({ title: r['title'] as string, url: r['url'] as string })
  for (const url of Array.isArray(d['citations']) ? (d['citations'] as unknown[]) : [])
    if (typeof url === 'string') found.push({ url })
  const usage = (d['usage'] ?? {}) as Record<string, unknown>
  return {
    answer: (typeof d['output_text'] === 'string' ? d['output_text'] : texts.join('')).trim(),
    sources: cleanSources(found, max),
    tokens: Number(usage['input_tokens'] ?? 0) + Number(usage['output_tokens'] ?? 0) || 0
  }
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

  // Created on first use, then reused (their connections stay in the keep-alive pool).
  let anthropicClient: Anthropic | undefined
  let openaiClient: OpenAI | undefined
  let geminiClient: GoogleGenAI | undefined
  const anthropicSdk = () =>
    (anthropicClient ??= new Anthropic({
      apiKey: need(config.ANTHROPIC_API_KEY, 'Anthropic'),
      maxRetries: 1,
      ...(config.ANTHROPIC_BASE_URL ? { baseURL: config.ANTHROPIC_BASE_URL } : {})
    }))
  const openaiSdk = () =>
    (openaiClient ??= new OpenAI({
      apiKey: need(config.OPENAI_API_KEY, 'OpenAI'),
      maxRetries: 1,
      ...(config.OPENAI_BASE_URL ? { baseURL: config.OPENAI_BASE_URL } : {})
    }))
  const geminiSdk = () =>
    (geminiClient ??= new GoogleGenAI({ apiKey: need(config.GEMINI_API_KEY, 'Gemini') }))

  async function* anthropic(body: LlmStreamBody, signal: AbortSignal): AsyncIterable<LlmChunk> {
    const client = anthropicSdk()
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
    const client = openaiSdk()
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
    const ai = geminiSdk()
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
        const result = await openaiSdk().embeddings.create({ model, input: texts })
        return [...result.data]
          .sort((a, b) => a.index - b.index)
          .map((d) => Float32Array.from(d.embedding))
      }
      const result = await geminiSdk().models.embedContent({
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
    },

    async search(provider, query, maxSources, signal) {
      const model = SEARCH_MODELS[provider]
      if (provider === 'openai') {
        // Responses API with the web_search tool; sources are the url_citation annotations.
        const res = await openaiSdk().responses.create(
          {
            model,
            instructions: SEARCH_INSTRUCTIONS,
            input: query,
            tools: [{ type: 'web_search' }],
            max_output_tokens: SEARCH_MAX_TOKENS
          },
          { signal }
        )
        const found: { title?: string; url?: string }[] = []
        for (const item of res.output)
          if (item.type === 'message')
            for (const c of item.content)
              if (c.type === 'output_text')
                for (const a of c.annotations)
                  if (a.type === 'url_citation') found.push({ title: a.title, url: a.url })
        return {
          provider,
          model,
          answer: res.output_text.trim(),
          sources: cleanSources(found, maxSources),
          tokens: (res.usage?.input_tokens ?? 0) + (res.usage?.output_tokens ?? 0)
        }
      }
      if (provider === 'gemini') {
        // Grounding with Google Search; sources are the grounding chunks.
        const res = await geminiSdk().models.generateContent({
          model,
          contents: query,
          config: {
            systemInstruction: SEARCH_INSTRUCTIONS,
            tools: [{ googleSearch: {} }],
            maxOutputTokens: SEARCH_MAX_TOKENS,
            abortSignal: signal
          }
        })
        const chunks = res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? []
        const meta = res.usageMetadata
        return {
          provider,
          model,
          answer: (res.text ?? '').trim(),
          sources: cleanSources(
            chunks.map((c) => ({ title: c.web?.title, url: c.web?.uri })),
            maxSources
          ),
          tokens: (meta?.promptTokenCount ?? 0) + (meta?.candidatesTokenCount ?? 0)
        }
      }
      const res = await fetch(
        `${config.PERPLEXITY_BASE_URL ?? 'https://api.perplexity.ai'}/v1/agent`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${need(config.PERPLEXITY_API_KEY, 'Perplexity')}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model,
            instructions: SEARCH_INSTRUCTIONS,
            input: query,
            max_output_tokens: SEARCH_MAX_TOKENS
          }),
          signal
        }
      )
      if (!res.ok) {
        await res.body?.cancel()
        throw new ProviderError(
          `Perplexity search failed (HTTP ${res.status})`,
          res.status === 429 ? 429 : 502
        )
      }
      return { provider, model, ...parsePerplexity(await res.json(), maxSources) }
    },

    async warm() {
      // Any reply keeps the connection open, so these go to the bare host without a key.
      const hosts = [
        config.ANTHROPIC_API_KEY && (config.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com'),
        config.OPENAI_API_KEY && (config.OPENAI_BASE_URL ?? 'https://api.openai.com'),
        config.GEMINI_API_KEY && 'https://generativelanguage.googleapis.com',
        config.PERPLEXITY_API_KEY && (config.PERPLEXITY_BASE_URL ?? 'https://api.perplexity.ai'),
        config.DEEPGRAM_API_KEY && 'https://api.deepgram.com',
        config.ASSEMBLYAI_API_KEY && 'https://token.assemblyai.com'
      ].filter((h): h is string => !!h)
      const origins = [...new Set(hosts.map((h) => new URL(h).origin))]
      await Promise.all(
        origins.map(async (origin) => {
          try {
            const res = await fetch(origin, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
            await res.body?.cancel()
          } catch {
            // Unreachable for now: the next warm-up (or request) tries again.
          }
        })
      )
      return origins
    }
  }
}
