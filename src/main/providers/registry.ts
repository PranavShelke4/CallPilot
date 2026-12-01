/**
 * Every provider CallPilot can use, with what it can do and its current models. Model IDs come
 * from the ONE config file (src/shared/llmModels.ts); this file only adds capabilities.
 *
 *   Speech-to-text: Deepgram, AssemblyAI, Speechmatics, OpenAI
 *   Answers (LLM):  OpenAI, Anthropic, Google (Gemini), Groq, Cerebras
 *   Web search:     OpenAI, Google (Gemini), Perplexity
 */
import { PROVIDER_INFO, type KeyProvider } from '@shared/keys'
import {
  LLM_CONFIG,
  SEARCH_CONFIG,
  STT_MODELS,
  type LlmProviderId,
  type SearchProviderId
} from '@shared/llmModels'
import type { ProviderEntry, ProviderKind, ProviderModel } from '@shared/providers'
import type { SttProviderId } from '@shared/stt'
import { TRANSCRIPTION_LANGUAGES } from '@shared/transcript'

/** All offered transcription languages (every speech-to-text provider takes all of them). */
const STT_LANGUAGES = TRANSCRIPTION_LANGUAGES.map((l) => l.code)

interface Spec {
  id: KeyProvider
  label: string
  /** Speech-to-text models this key unlocks (Deepgram: Nova-3 and Flux). */
  stt?: SttProviderId[]
  llm?: LlmProviderId
  search?: SearchProviderId
}

const SPECS: Spec[] = [
  { id: 'deepgram', label: 'Deepgram', stt: ['deepgram', 'deepgram-flux'] },
  { id: 'assemblyai', label: 'AssemblyAI', stt: ['assemblyai'] },
  { id: 'speechmatics', label: 'Speechmatics', stt: ['speechmatics'] },
  { id: 'openai', label: 'OpenAI', stt: ['openai'], llm: 'openai', search: 'openai' },
  { id: 'anthropic', label: 'Anthropic', llm: 'anthropic' },
  { id: 'gemini', label: 'Google (Gemini)', llm: 'gemini', search: 'gemini' },
  { id: 'groq', label: 'Groq', llm: 'groq' },
  { id: 'cerebras', label: 'Cerebras', llm: 'cerebras' },
  { id: 'perplexity', label: 'Perplexity', search: 'perplexity' }
]

function build(spec: Spec): ProviderEntry {
  const kinds: ProviderKind[] = []
  const models: ProviderModel[] = []
  if (spec.stt?.length) {
    kinds.push('stt')
    for (const id of spec.stt) {
      const m = STT_MODELS[id]
      models.push({ id: m.id, label: m.label, kind: 'stt' })
    }
  }
  if (spec.llm) {
    kinds.push('llm')
    for (const m of LLM_CONFIG[spec.llm].models) {
      models.push({
        id: m.id,
        label: m.label,
        kind: 'llm',
        vision: m.vision,
        ...(m.note ? { note: m.note } : {})
      })
    }
  }
  if (spec.search) {
    kinds.push('search')
    const s = SEARCH_CONFIG[spec.search]
    models.push({ id: s.model, label: s.model, kind: 'search', note: s.method })
  }
  return {
    id: spec.id,
    label: spec.label,
    kinds,
    capabilities: {
      // Every provider here streams: speech-to-text over WebSockets, answers token by token.
      // Perplexity is search-only (results arrive whole).
      streaming: spec.stt !== undefined || spec.llm !== undefined,
      vision: models.some((m) => m.vision === true),
      webSearch: spec.search !== undefined,
      languages: spec.llm ? 'all' : spec.stt ? STT_LANGUAGES : 'all'
    },
    models,
    consoleUrl: PROVIDER_INFO[spec.id].consoleUrl
  }
}

export const PROVIDER_REGISTRY: readonly ProviderEntry[] = SPECS.map(build)

export function providerEntry(id: KeyProvider): ProviderEntry | undefined {
  return PROVIDER_REGISTRY.find((p) => p.id === id)
}

/** Providers with a given role, e.g. every speech-to-text provider. */
export function providersFor(kind: ProviderKind): ProviderEntry[] {
  return PROVIDER_REGISTRY.filter((p) => p.kinds.includes(kind))
}
