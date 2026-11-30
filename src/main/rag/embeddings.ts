/**
 * Embeddings for document retrieval, with the provider/model chosen in Settings (OpenAI
 * text-embedding-3-small by default; Gemini gemini-embedding-2 as the alternative).
 * Keys are read here in main, like every other provider call.
 */
import { GoogleGenAI } from '@google/genai'
import OpenAI from 'openai'
import {
  effectiveEmbeddingModel,
  EMBEDDING_CONFIG,
  type EmbeddingProviderId
} from '@shared/llmModels'
import { cloud } from '../cloud'
import { getApiKey } from '../keys'
import { getSettings } from '../settings'

export class EmbeddingUnavailable extends Error {}

const BATCH = 64
const TIMEOUT_MS = 20_000

export interface EmbeddingSelection {
  provider: EmbeddingProviderId
  model: string
}

export function embeddingSelection(): EmbeddingSelection {
  const s = getSettings()
  return {
    provider: s.embeddingProvider,
    model: effectiveEmbeddingModel(s.embeddingProvider, s.embeddingModel)
  }
}

/** Why retrieval can't run right now (no key for the embedding provider), or null. */
export function embeddingProblem(): string | null {
  if (getSettings().cloudMode === 'cloud') {
    return cloud.active()
      ? null
      : 'Sign in to CallPilot cloud (Settings > Account) to search your documents.'
  }
  const { provider } = embeddingSelection()
  return getApiKey(provider)
    ? null
    : `Add a ${EMBEDDING_CONFIG[provider].label} API key to search your documents (embeddings).`
}

/** Embeds texts in batches; one vector per text, in order. */
export async function embedTexts(
  texts: string[],
  purpose: 'document' | 'query',
  signal?: AbortSignal
): Promise<{ model: string; vectors: Float32Array[] }> {
  const { provider, model } = embeddingSelection()
  if (getSettings().cloudMode === 'cloud') {
    const vectors: Float32Array[] = []
    for (let i = 0; i < texts.length; i += BATCH) {
      vectors.push(...(await cloud.embed(provider, model, texts.slice(i, i + BATCH), purpose)))
    }
    return { model, vectors }
  }
  const key = getApiKey(provider)
  if (!key) throw new EmbeddingUnavailable(embeddingProblem() ?? 'No embedding key')
  const vectors: Float32Array[] = []

  if (provider === 'openai') {
    const client = new OpenAI({ apiKey: key, maxRetries: 2, timeout: TIMEOUT_MS })
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH)
      const result = await client.embeddings.create({ model, input: batch }, { signal })
      for (const item of [...result.data].sort((a, b) => a.index - b.index)) {
        vectors.push(Float32Array.from(item.embedding))
      }
    }
  } else {
    const ai = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: TIMEOUT_MS } })
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH)
      const result = await ai.models.embedContent({
        model,
        contents: batch,
        config: {
          taskType: purpose === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
          ...(signal ? { abortSignal: signal } : {})
        }
      })
      for (const e of result.embeddings ?? []) vectors.push(Float32Array.from(e.values ?? []))
    }
  }
  if (vectors.length !== texts.length)
    throw new Error('The embedding service returned the wrong number of vectors')
  return { model, vectors }
}
