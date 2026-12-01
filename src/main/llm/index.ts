/**
 * LLM access for the main process. Keys are read from the encrypted keystore here and
 * never leave main; the renderer only gets model lists and the usage log.
 *
 *   assist(req)     streams an answer with the provider/model chosen in Settings
 *                   (a new assist cancels the previous one)
 *   cancelAssist()  stops the running answer
 *   getLlmUsage()   tokens in/out per request for this session
 */
import {
  effectiveModel,
  LLM_CONFIG,
  type LlmLane,
  type LlmModelList,
  type LlmProviderId
} from '@shared/llmModels'
import { app } from 'electron'
import { cloud } from '../cloud'
import { CloudLlmProvider } from '../cloud/llm'
import { getApiKey } from '../keys'
import { mark } from '../latency'
import { createLogger } from '../logger'
import { currentSession } from '../sessions'
import { getSettings } from '../settings'
import { AnthropicProvider } from './providers/anthropic'
import { GeminiProvider } from './providers/gemini'
import { OpenAiProvider } from './providers/openai'
import { OpenAiCompatibleProvider } from './providers/openaiCompatible'
import { LlmService, type AssistRequest, type CompleteRequest } from './service'
import { LlmError, type LlmProvider } from './types'

import { isMockAnswers, MockLlmProvider } from '../dev/mockAnswers'
export type { AssistRequest } from './service'
export { LlmError } from './types'

const log = createLogger('llm')

/** Dev only: CALLPILOT_LLM_URL=http://... points the selected provider's SDK at a local server. */
function devOptions(): { baseURL?: string } {
  const url = app.isPackaged ? undefined : process.env['CALLPILOT_LLM_URL']
  return url ? { baseURL: url } : {}
}

const FACTORIES: Record<LlmProviderId, (key: string) => LlmProvider> = {
  anthropic: (key) => new AnthropicProvider(key, devOptions()),
  openai: (key) => new OpenAiProvider(key, devOptions()),
  gemini: (key) => new GeminiProvider(key, devOptions()),
  groq: (key) => new OpenAiCompatibleProvider('groq', key, devOptions()),
  cerebras: (key) => new OpenAiCompatibleProvider('cerebras', key, devOptions())
}

// One client per provider, rebuilt when the saved key changes.
const clients = new Map<LlmProviderId, { key: string; provider: LlmProvider }>()

const cloudProviders = new Map<LlmProviderId, LlmProvider>()

const mockProvider = new MockLlmProvider()

function providerFor(id: LlmProviderId): LlmProvider | null {
  // Dev only: canned answers streamed token by token (⋮ > Mock answers).
  if (isMockAnswers()) return mockProvider
  // CallPilot cloud: the server holds the keys (signing in is checked when it streams).
  if (getSettings().cloudMode === 'cloud') {
    let provider = cloudProviders.get(id)
    if (!provider) {
      provider = new CloudLlmProvider(cloud, id)
      cloudProviders.set(id, provider)
    }
    return provider
  }
  const key = getApiKey(id)
  if (!key) {
    clients.delete(id)
    return null
  }
  const cached = clients.get(id)
  if (cached?.key === key) return cached.provider
  const provider = FACTORIES[id](key)
  clients.set(id, { key, provider })
  return provider
}

/**
 * The two lanes from Settings > AI & Answers:
 *   quality lane  llmProvider / llmModel: answers
 *   fast lane     fastLlmProvider / fastLlmModel ('' = the quality provider / its fast model):
 *                 quick checks and the answer failover
 */
const service = new LlmService({
  providerFor,
  // t_llm_start / t_first_token for every request (answers use the answer id).
  mark: (event, id) => void mark(event, currentSession().id, id),
  selection: () => {
    const { llmProvider, llmModel } = getSettings()
    return { provider: llmProvider, model: effectiveModel(llmProvider, llmModel) }
  },
  fastSelection: () => {
    const s = getSettings()
    const provider = s.fastLlmProvider || s.llmProvider
    return { provider, model: s.fastLlmModel || LLM_CONFIG[provider].fastModel }
  },
  log
})

/** Streams an answer; cancels any answer still running. */
export function assist(req: AssistRequest): AsyncIterable<string> {
  return service.assist(req)
}

/** One short call with the provider's fast model; doesn't affect a running answer. */
export function completeLlm(req: CompleteRequest): Promise<string> {
  return service.complete(req)
}

/** Stops the answer streaming on `lane`, or every stream. */
export function cancelAssist(lane?: LlmLane): void {
  service.cancel(lane)
}

export function getLlmUsage() {
  return service.getUsage()
}

/** A new session starts an empty usage log (and stops any answer in progress). */
export function resetLlmSession(): void {
  service.cancel()
  service.resetUsage()
}

/** Model ids the provider's API offers to the saved key. */
export async function listLlmModels(provider: LlmProviderId): Promise<LlmModelList> {
  let client: LlmProvider | null
  try {
    client = providerFor(provider)
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
  if (!client) {
    return { ok: false, error: `No ${LLM_CONFIG[provider].label} key saved.` }
  }
  try {
    const models = await client.listModels()
    return { ok: true, models: models.sort() }
  } catch (error) {
    const message = error instanceof LlmError ? error.message : String(error)
    log.warn(`Listing ${provider} models failed: ${message}`)
    return { ok: false, error: message }
  }
}

/**
 * Warm-up (Settings > Speed): one tiny request per lane when a session starts, so each lane's
 * connection (TLS, DNS, HTTP/2) is open on the shared agent before the first real answer.
 * Each lane's time to first token goes in the usage log. Failures are ignored.
 */
let warmedFor: string | null = null
export function warmUpLlm(sessionId: string): void {
  if (!getSettings().warmUpOnStart || warmedFor === sessionId) return
  warmedFor = sessionId
  void service.warmLanes().catch(() => {})
}
