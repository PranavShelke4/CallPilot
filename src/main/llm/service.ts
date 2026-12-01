/**
 * Runs LLM requests on top of an LlmProvider, with two lanes from Settings:
 *   quality lane  answers (Assist): selection()
 *   fast lane     quick checks, drafts and warm-ups: fastSelection()
 *
 *   - cancellation: at most one live stream per lane; a new assist() on a lane aborts that
 *     lane's previous one (AbortController), and callers can pass their own signal
 *   - retries: a live answer is retried at most once, on 429 / 5xx / network errors, with
 *     jittered backoff (honouring Retry-After), and only before the first token arrives:
 *     retrying after text has streamed would duplicate it
 *   - hard timeout: no first token within 6 s (or a failure the retry didn't fix) and the
 *     request moves to the other lane's provider/model, once
 *   - timeouts after that: idle gap between chunks, and total
 *   - vision fallback: if images are attached and the selected model can't take them, the
 *     configured vision model is used instead
 *   - marks: llm_start and llm_first_token for every request (deps.mark), and the time to
 *     first token in the usage log
 *   - prompt caching: systemPrefix (session-static) is passed through untouched, with a
 *     cache key derived from it for providers that route by key (OpenAI)
 *   - usage log: tokens in/out (and cache reads) per request for the session
 */
import { createHash, randomUUID } from 'node:crypto'
import { LLM_CONFIG, type LlmLane, type LlmProviderId, type LlmUsageEntry } from '@shared/llmModels'
import {
  LlmError,
  type ChatMsg,
  type JsonOutput,
  type LlmProvider,
  type LlmUsage,
  type PdfDocument
} from './types'

export interface AssistRequest {
  /** Ties the request's marks to the answer (default: a new id). */
  id?: string | undefined
  /** Which lane streams it (default quality). A new request cancels that lane's previous one. */
  lane?: LlmLane | undefined
  /** Cancels this request (in addition to a newer request on the same lane). */
  signal?: AbortSignal | undefined
  /** Session-static start of the system prompt (cached by the provider). */
  systemPrefix?: string | undefined
  system: string
  messages: ChatMsg[]
  images?: Buffer[]
  documents?: PdfDocument[]
  maxTokens?: number
  temperature?: number
  /** Called once when the request ends, with its model and token counts. */
  onUsage?: (usage: AnswerUsage) => void
}

export interface AnswerUsage {
  model: string
  inputTokens: number
  outputTokens: number
  estimated: boolean
}

/** A short one-off call: the text is collected, not streamed to the UI. */
export interface CompleteRequest {
  systemPrefix?: string | undefined
  system: string
  messages: ChatMsg[]
  maxTokens: number
  /** Default: the fast lane's model. */
  model?: string | undefined
  /** Default 10 s. */
  timeoutMs?: number | undefined
  signal?: AbortSignal | undefined
  /** JSON mode (a quick check that returns a JSON object). */
  json?: JsonOutput | undefined
}

export interface Selection {
  provider: LlmProviderId
  model: string
}

export type LlmMark = 'llm_start' | 'llm_first_token'

export interface LlmServiceDeps {
  /** The provider for this id, or null if no API key is saved. */
  providerFor(id: LlmProviderId): LlmProvider | null
  /** The quality lane (answers). */
  selection(): Selection
  /** The fast lane (quick checks, warm-up, failover for answers); default: the quality lane's provider's fast model. */
  fastSelection?: () => Selection
  /** Latency marks for every request; `id` is the answer id for answers. */
  mark?: (event: LlmMark, id: string) => void
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  random?: () => number
  timeouts?: Partial<Timeouts>
  log?: { info(m: string): void; warn(m: string): void }
  /** Every request's usage, as it is logged (the cost guard adds them up). */
  onUsage?: (entry: LlmUsageEntry) => void
}

export interface Timeouts {
  /** No first token by then: the request moves to the other lane. */
  firstTokenMs: number
  idleMs: number
  totalMs: number
}

export const DEFAULT_TIMEOUTS: Timeouts = { firstTokenMs: 6000, idleMs: 30_000, totalMs: 180_000 }
/** Retries for a live answer (on 429 / 5xx / network, before the first token). */
export const LIVE_RETRIES = 1
export const DEFAULT_MAX_TOKENS = 1024
const IMAGE_TOKEN_ESTIMATE = 1000

/** Rough token estimate (~4 characters per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/** A short, stable id for a system prefix (OpenAI prompt_cache_key). */
export function cacheKeyFor(prefix: string | undefined): string | undefined {
  if (!prefix) return undefined
  return `cp-${createHash('sha256').update(prefix).digest('hex').slice(0, 24)}`
}

/** Worth one retry: rate limits, server errors and dropped connections. */
function retryableLive(error: LlmError): boolean {
  return error.kind === 'rate_limit' || error.kind === 'server' || error.kind === 'network'
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new LlmError('aborted', 'Request cancelled'))
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new LlmError('aborted', 'Request cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

const sameLane = (a: Selection, b: Selection) => a.provider === b.provider && a.model === b.model
const laneLabel = (s: Selection) => `${LLM_CONFIG[s.provider].label} ${s.model}`

export interface WarmResult {
  /** The lane it was warmed for; null for a provider measured for comparison. */
  lane: 'quality' | 'fast' | null
  provider: LlmProviderId
  model: string
  ttftMs: number | null
  error?: string | undefined
}

export class LlmService {
  /** The live stream on each lane. */
  private current: Record<LlmLane, AbortController | null> = { quality: null, fast: null }
  /** The latest warm time to first token per provider (Diagnostics compares them). */
  private warmResults = new Map<LlmProviderId, WarmResult & { measuredAt: number }>()
  private usage: LlmUsageEntry[] = []
  private readonly timeouts: Timeouts
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  private readonly random: () => number

  constructor(private readonly deps: LlmServiceDeps) {
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts }
    this.sleep = deps.sleep ?? abortableSleep
    this.random = deps.random ?? Math.random
  }

  /** The two lanes. */
  lanes(): { quality: Selection; fast: Selection } {
    const quality = this.deps.selection()
    const fast = this.deps.fastSelection?.() ?? {
      provider: quality.provider,
      model: LLM_CONFIG[quality.provider].fastModel
    }
    return { quality, fast }
  }

  /** Cancels the running stream on `lane`, or on both lanes. */
  cancel(lane?: LlmLane): void {
    for (const l of lane ? [lane] : (['quality', 'fast'] as const)) {
      this.current[l]?.abort()
      this.current[l] = null
    }
  }

  /** The session's usage log, oldest first. */
  getUsage(): LlmUsageEntry[] {
    return this.usage.map((u) => ({ ...u }))
  }

  resetUsage(): void {
    this.usage = []
  }

  private addUsage(entry: LlmUsageEntry): void {
    this.usage.push(entry)
    this.deps.onUsage?.({ ...entry })
  }

  /**
   * Warm-up at session start: one tiny request per lane (once if both lanes are the same), so
   * TLS, DNS and the HTTP/2 connection are up before the first answer. Records each lane's
   * time to first token in the usage log. Never throws.
   */
  async warmLanes(): Promise<WarmResult[]> {
    const { quality, fast } = this.lanes()
    return this.warmEach([
      { lane: 'quality', selection: quality },
      ...(sameLane(quality, fast) ? [] : [{ lane: 'fast' as const, selection: fast }])
    ])
  }

  /**
   * Measures providers' warm time to first token (Settings › Speed › Diagnostics): one tiny
   * request each, on the model given. A provider a lane uses is reported with that lane.
   */
  async measureProviders(selections: readonly Selection[]): Promise<WarmResult[]> {
    const { quality, fast } = this.lanes()
    const laneOf = (s: Selection): WarmResult['lane'] =>
      sameLane(s, fast) ? 'fast' : sameLane(s, quality) ? 'quality' : null
    return this.warmEach(selections.map((selection) => ({ lane: laneOf(selection), selection })))
  }

  /** The latest warm result per provider, fastest first. */
  getWarmResults(): (WarmResult & { measuredAt: number })[] {
    const { quality, fast } = this.lanes()
    return [...this.warmResults.values()]
      .map((r) => ({
        ...r,
        // Lanes may have changed since it was measured.
        lane: sameLane(r, fast)
          ? ('fast' as const)
          : sameLane(r, quality)
            ? ('quality' as const)
            : null
      }))
      .sort((a, b) => (a.ttftMs ?? Infinity) - (b.ttftMs ?? Infinity))
  }

  private warmEach(
    targets: readonly { lane: WarmResult['lane']; selection: Selection }[]
  ): Promise<WarmResult[]> {
    return Promise.all(
      targets.map(async ({ lane, selection }): Promise<WarmResult> => {
        const startedAt = Date.now()
        const base = { lane, provider: selection.provider, model: selection.model }
        const record = (status: LlmUsageEntry['status'], ttftMs?: number, error?: string) =>
          this.addUsage({
            id: randomUUID(),
            provider: selection.provider,
            model: selection.model,
            startedAt,
            durationMs: Date.now() - startedAt,
            inputTokens: 0,
            outputTokens: 0,
            estimated: true,
            status,
            purpose: 'warmup',
            retries: 0,
            ttftMs,
            error
          })
        let provider: LlmProvider | null
        try {
          provider = this.deps.providerFor(selection.provider)
        } catch (error) {
          return { ...base, ttftMs: null, error: (error as Error).message }
        }
        if (!provider) return { ...base, ttftMs: null, error: 'no API key' }
        try {
          const ttftMs = await provider.warm(selection.model)
          record('ok', ttftMs)
          this.warmResults.set(selection.provider, { ...base, ttftMs, measuredAt: Date.now() })
          this.deps.log?.info(
            `Warmed ${lane ? `the ${lane} lane` : 'for comparison'} (${laneLabel(selection)}): ${ttftMs} ms to first token`
          )
          return { ...base, ttftMs }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          record('error', undefined, message)
          return { ...base, ttftMs: null, error: message }
        }
      })
    )
  }

  /**
   * One short call on the fast lane (or the quality lane's provider with `model`), returning
   * the whole text. Independent of assist(): it doesn't cancel a running answer and isn't
   * cancelled by one. No retries: callers use it for optional checks.
   */
  async complete(req: CompleteRequest): Promise<string> {
    const { quality, fast } = this.lanes()
    const selection: Selection = req.model ? quality : fast
    const provider = this.deps.providerFor(selection.provider)
    if (!provider) {
      throw new LlmError('auth', `No ${LLM_CONFIG[selection.provider].label} API key saved.`)
    }
    const model = req.model ?? selection.model
    const id = randomUUID()
    const abort = new AbortController()
    const onAbort = () => abort.abort()
    req.signal?.addEventListener('abort', onAbort, { once: true })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort.abort()
    }, req.timeoutMs ?? 10_000)

    const startedAt = Date.now()
    let ttftMs: number | undefined
    let output = ''
    let reported: LlmUsage | null = null
    const record = (status: LlmUsageEntry['status'], error?: string) => {
      const inputText =
        (req.systemPrefix ?? '') + req.system + req.messages.map((m) => m.content).join('\n')
      this.addUsage({
        id,
        provider: selection.provider,
        model,
        startedAt,
        durationMs: Date.now() - startedAt,
        inputTokens: reported?.inputTokens ?? estimateTokens(inputText),
        outputTokens: reported?.outputTokens ?? estimateTokens(output),
        cachedInputTokens: reported?.cachedInputTokens,
        estimated: !reported,
        status,
        purpose: 'classify',
        retries: 0,
        ttftMs,
        error
      })
    }

    this.deps.mark?.('llm_start', id)
    try {
      for await (const chunk of provider.stream({
        systemPrefix: req.systemPrefix,
        system: req.system,
        messages: req.messages,
        model,
        temperature: 0,
        maxTokens: req.maxTokens,
        signal: abort.signal,
        cacheKey: cacheKeyFor(req.systemPrefix),
        ...(req.json ? { json: req.json } : {}),
        onUsage: (u) => {
          reported = u
        }
      })) {
        if (ttftMs === undefined && chunk) {
          ttftMs = Date.now() - startedAt
          this.deps.mark?.('llm_first_token', id)
        }
        output += chunk
      }
      record('ok')
      return output
    } catch (raw) {
      const error = timedOut
        ? new LlmError('timeout', 'The quick check timed out')
        : raw instanceof LlmError
          ? raw
          : new LlmError('network', String(raw))
      record(error.kind === 'aborted' ? 'cancelled' : 'error', error.message)
      throw error
    } finally {
      clearTimeout(timer)
      req.signal?.removeEventListener('abort', onAbort)
    }
  }

  /** Model to use: the selected one, or the vision model when images need it. */
  resolveModel(
    provider: LlmProvider,
    selection: Selection,
    hasImages: boolean
  ): { model: string; fallbackFrom?: string } {
    if (!hasImages || provider.supportsVision(selection.model)) return { model: selection.model }
    const visionModel = LLM_CONFIG[selection.provider].visionModel
    if (!visionModel) {
      const label = LLM_CONFIG[selection.provider].label
      throw new LlmError(
        'bad_request',
        `${label} has no model that can read images. For screenshots, pick Anthropic, OpenAI or Gemini in Settings > AI & Answers.`
      )
    }
    return { model: visionModel, fallbackFrom: selection.model }
  }

  /** The other lane, if it can take this request (a different provider/model, key saved, images). */
  private failoverTarget(
    from: Selection,
    hasImages: boolean
  ): { provider: LlmProvider; selection: Selection; model: string } | null {
    const { quality, fast } = this.lanes()
    const other = sameLane(from, quality) ? fast : quality
    if (sameLane(other, from)) return null
    try {
      const provider = this.deps.providerFor(other.provider)
      if (!provider) return null
      const { model } = this.resolveModel(provider, other, hasImages)
      return { provider, selection: other, model }
    } catch {
      return null // e.g. no vision model on that provider
    }
  }

  /**
   * Streams an answer on a lane (default quality). Starting a new one on the same lane cancels
   * the previous one there, whose stream then ends with an LlmError of kind 'aborted'.
   */
  async *assist(req: AssistRequest): AsyncIterable<string> {
    const lane = req.lane ?? 'quality'
    this.cancel(lane)
    const outer = new AbortController()
    this.current[lane] = outer
    if (req.signal?.aborted) outer.abort()
    else req.signal?.addEventListener('abort', () => outer.abort(), { once: true })
    const id = req.id ?? randomUUID()
    const hasImages = (req.images?.length ?? 0) + (req.documents?.length ?? 0) > 0

    let selection = lane === 'fast' ? this.lanes().fast : this.deps.selection()
    let provider = this.deps.providerFor(selection.provider)
    if (!provider) {
      throw new LlmError(
        'auth',
        `Add your ${LLM_CONFIG[selection.provider].label} API key in Settings > API keys.`
      )
    }
    const resolved = this.resolveModel(provider, selection, hasImages)
    let model = resolved.model
    if (resolved.fallbackFrom) {
      this.deps.log?.info(
        `${resolved.fallbackFrom} can't read images; using ${model} for this request`
      )
    }

    const entry: LlmUsageEntry = {
      id: randomUUID(),
      provider: selection.provider,
      model,
      startedAt: Date.now(),
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimated: true,
      status: 'ok',
      purpose: 'answer',
      visionFallbackFrom: resolved.fallbackFrom,
      retries: 0
    }
    let output = ''
    let reported: LlmUsage | null = null

    const finish = (status: LlmUsageEntry['status'], error?: string) => {
      entry.durationMs = Date.now() - entry.startedAt
      entry.status = status
      entry.error = error
      entry.provider = selection.provider
      entry.model = model
      if (reported) {
        entry.inputTokens = reported.inputTokens
        entry.outputTokens = reported.outputTokens
        entry.cachedInputTokens = reported.cachedInputTokens
        entry.estimated = false
      } else {
        const inputText =
          (req.systemPrefix ?? '') + req.system + req.messages.map((m) => m.content).join('\n')
        entry.inputTokens =
          estimateTokens(inputText) + (req.images?.length ?? 0) * IMAGE_TOKEN_ESTIMATE
        entry.outputTokens = estimateTokens(output)
      }
      this.addUsage(entry)
      if (this.current[lane] === outer) this.current[lane] = null
      req.onUsage?.({
        model,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        estimated: entry.estimated
      })
    }

    let retries = 0
    let failedOver = false
    this.deps.mark?.('llm_start', id)
    for (;;) {
      const attemptAbort = new AbortController()
      const onOuterAbort = () => attemptAbort.abort()
      outer.signal.addEventListener('abort', onOuterAbort, { once: true })
      const attemptStart = Date.now()
      let timedOut: string | null = null
      let gotFirstToken = false
      const timeout = (what: string) => () => {
        timedOut = what
        attemptAbort.abort()
      }
      let idleTimer = setTimeout(
        timeout(`No first token within ${this.timeouts.firstTokenMs / 1000} s`),
        this.timeouts.firstTokenMs
      )
      const totalTimer = setTimeout(timeout('The answer took too long'), this.timeouts.totalMs)
      const clearTimers = () => {
        clearTimeout(idleTimer)
        clearTimeout(totalTimer)
        outer.signal.removeEventListener('abort', onOuterAbort)
      }

      try {
        for await (const chunk of provider.stream({
          systemPrefix: req.systemPrefix,
          system: req.system,
          messages: req.messages,
          ...(req.images?.length ? { images: req.images } : {}),
          ...(req.documents?.length ? { documents: req.documents } : {}),
          model,
          temperature: req.temperature ?? 0.3,
          maxTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
          signal: attemptAbort.signal,
          cacheKey: cacheKeyFor(req.systemPrefix),
          onUsage: (u) => {
            reported = u
          }
        })) {
          if (!gotFirstToken) {
            gotFirstToken = true
            entry.ttftMs = Date.now() - attemptStart
            this.deps.mark?.('llm_first_token', id)
          }
          clearTimeout(idleTimer)
          idleTimer = setTimeout(timeout('The model stopped responding'), this.timeouts.idleMs)
          output += chunk
          yield chunk
        }
        clearTimers()
        finish('ok')
        return
      } catch (raw) {
        clearTimers()
        let error = raw instanceof LlmError ? raw : new LlmError('network', String(raw))
        if (outer.signal.aborted) {
          finish('cancelled')
          throw new LlmError('aborted', 'Request cancelled')
        }
        if (timedOut) error = new LlmError('timeout', timedOut)
        if (gotFirstToken) {
          finish('error', error.message)
          throw error
        }

        // One retry for 429 / 5xx / network.
        if (retryableLive(error) && retries < LIVE_RETRIES) {
          retries++
          entry.retries = retries
          const backoff = 400 * (0.75 + this.random() * 0.5)
          const delay = Math.min(error.retryAfterMs ?? backoff, 2000)
          this.deps.log?.warn(`${error.message}; retrying in ${Math.round(delay)} ms`)
          try {
            await this.sleep(delay, outer.signal)
          } catch {
            finish('cancelled')
            throw new LlmError('aborted', 'Request cancelled')
          }
          continue
        }

        // The 6 s hard timeout, or a failure the retry didn't fix: the other lane, once.
        const target =
          !failedOver && (error.kind === 'timeout' || retryableLive(error))
            ? this.failoverTarget(selection, hasImages)
            : null
        if (target) {
          failedOver = true
          this.deps.log?.warn(
            `${laneLabel(selection)}: ${error.message}; answering with ${laneLabel(target.selection)}`
          )
          entry.failoverFrom = `${selection.provider}/${model}`
          selection = target.selection
          provider = target.provider
          model = target.model
          continue
        }
        finish('error', error.message)
        throw error
      }
    }
  }
}
