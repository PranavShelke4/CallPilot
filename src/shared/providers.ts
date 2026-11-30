/**
 * Provider registry and health: the shapes main sends to the renderer. The registry itself
 * is built in src/main/providers/registry.ts from the model config in llmModels.ts.
 */
import type { KeyProvider } from './keys'

export type ProviderKind = 'stt' | 'llm' | 'search'

export interface ProviderCapabilities {
  /** Results arrive as they are produced (tokens / partial transcripts). */
  streaming: boolean
  /** At least one model reads images. */
  vision: boolean
  /** Can search the web while answering. */
  webSearch: boolean
  /** Language codes it handles, or 'all' (LLMs answer in any major language). */
  languages: readonly string[] | 'all'
}

export interface ProviderModel {
  id: string
  label: string
  kind: ProviderKind
  vision?: boolean
  note?: string
}

export interface ProviderEntry {
  /** The key it uses (one key per company). */
  id: KeyProvider
  label: string
  kinds: ProviderKind[]
  capabilities: ProviderCapabilities
  models: ProviderModel[]
  consoleUrl: string
}

export type HealthStatus = 'green' | 'amber' | 'red' | 'unknown'

export interface ProviderHealth {
  status: HealthStatus
  latencyMs: number | null
  message: string
  checkedAt: string | null
}

/** providers:list: the registry, which providers have a key, and their last health check. */
export interface ProvidersState {
  providers: (ProviderEntry & { configured: boolean; health: ProviderHealth })[]
  /** The monitor runs while a session is listening. */
  monitoring: boolean
}

/** Slower than this (round trip of the check) counts as amber. */
export const HEALTH_SLOW_MS = 1500
export const HEALTH_INTERVAL_MS = 60_000

export const UNKNOWN_HEALTH: ProviderHealth = {
  status: 'unknown',
  latencyMs: null,
  message: 'Not checked yet',
  checkedAt: null
}

/**
 * Green: works and answers quickly. Amber: works but slow, or rate limited right now.
 * Red: fails (bad key, unreachable, provider errors).
 */
export function healthStatus(ok: boolean, latencyMs: number, message: string): HealthStatus {
  if (!ok) return 'red'
  if (latencyMs > HEALTH_SLOW_MS || /rate limited/i.test(message)) return 'amber'
  return 'green'
}
