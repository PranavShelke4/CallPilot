/**
 * Runs LLM requests on top of an LlmProvider:
 *   - cancellation: a new assist() aborts the previous one (AbortController)
 *   - retries: 429 / 5xx / network / timeout errors are retried with exponential
 *     backoff (honouring Retry-After), but only before the first token arrives: retrying
 *     after text has streamed would duplicate it
 *   - timeouts: first token, idle gap between chunks, and total
 *   - vision fallback: if images are attached and the selected model can't take them,
 *     the configured vision model is used instead
 *   - usage log: tokens in/out per request for the session (provider-reported when
 *     available, otherwise estimated at ~4 characters per token)
 */
import { randomUUID } from 'node:crypto'
import { LLM_CONFIG, type LlmProviderId, type LlmUsageEntry } from '@shared/llmModels'
import { LlmError, type ChatMsg, type LlmProvider, type LlmUsage, type PdfDocument } from './types'

export interface AssistRequest {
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
  system: string
  messages: ChatMsg[]
  maxTokens: number
  /** Default: the selected provider's fast model. */
  model?: string | undefined
  /** Default 10 s. */
  timeoutMs?: number | undefined
  signal?: AbortSignal | undefined
}

export interface Selection {
  provider: LlmProviderId
  model: string
}

export interface LlmServiceDeps {
  /** The provider for this id, or null if no API key is saved. */
  providerFor(id: LlmProviderId): LlmProvider | null
  selection(): Selection
  /** The fast lane (question checks and other quick calls); default: the selection's fast model. */
  fastSelection?: () => Selection
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  random?: () => number
  timeouts?: Partial<Timeouts>
  log?: { info(m: string): void; warn(m: string): void }
}

export interface Timeouts {
  firstTokenMs: number
  idleMs: number
  totalMs: number
}

export const DEFAULT_TIMEOUTS: Timeouts = { firstTokenMs: 30_000, idleMs: 30_000, totalMs: 180_000 }
export const MAX_RETRIES = 3
export const DEFAULT_MAX_TOKENS = 1024
const IMAGE_TOKEN_ESTIMATE = 1000

/** Rough token estimate (~4 characters per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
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

export class LlmService {
  private current: AbortController | null = null
  private usage: LlmUsageEntry[] = []
  private readonly timeouts: Timeouts
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  private readonly random: () => number

  constructor(private readonly deps: LlmServiceDeps) {
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts }
    this.sleep = deps.sleep ?? abortableSleep
    this.random = deps.random ?? Math.random
  }

  /** Cancels the running request, if any. */
  cancel(): void {
    this.current?.abort()
    this.current = null
  }

  /** The session's usage log, oldest first. */
  getUsage(): LlmUsageEntry[] {
    return this.usage.map((u) => ({ ...u }))
  }

  resetUsage(): void {
    this.usage = []
  }

  /**
   * One short call with the selected provider's fast model (unless `model` is given),
   * returning the whole text. Independent of assist(): it doesn't cancel a running answer
   * and isn't cancelled by one. No retries: callers use it for optional checks.
   */
  async complete(req: CompleteRequest): Promise<string> {
    // A given model runs on the answer provider; otherwise the fast lane.
    const main = this.deps.selection()
    const selection: Selection = req.model
      ? main
      : (this.deps.fastSelection?.() ?? {
          provider: main.provider,
          model: LLM_CONFIG[main.provider].fastModel
        })
    const provider = this.deps.providerFor(selection.provider)
    if (!provider) {
      throw new LlmError('auth', `No ${LLM_CONFIG[selection.provider].label} API key saved.`)
    }
    const model = req.model ?? selection.model
    const abort = new AbortController()
    const onAbort = () => abort.abort()
    req.signal?.addEventListener('abort', onAbort, { once: true })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort.abort()
    }, req.timeoutMs ?? 10_000)

    const startedAt = Date.now()
    let output = ''
    let reported: LlmUsage | null = null
    const record = (status: LlmUsageEntry['status'], error?: string) => {
      const inputText = req.system + req.messages.map((m) => m.content).join('\n')
      this.usage.push({
        id: randomUUID(),
        provider: selection.provider,
        model,
        startedAt,
        durationMs: Date.now() - startedAt,
        inputTokens: reported?.inputTokens ?? estimateTokens(inputText),
        outputTokens: reported?.outputTokens ?? estimateTokens(output),
        estimated: !reported,
        status,
        purpose: 'classify',
        retries: 0,
        error
      })
    }

    try {
      for await (const chunk of provider.stream({
        system: req.system,
        messages: req.messages,
        model,
        temperature: 0,
        maxTokens: req.maxTokens,
        signal: abort.signal,
        onUsage: (u) => {
          reported = u
        }
      })) {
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

  /**
   * Streams an answer. Starting a new assist cancels the previous one, whose stream then
   * ends with an LlmError of kind 'aborted'.
   */
  async *assist(req: AssistRequest): AsyncIterable<string> {
    this.cancel()
    const outer = new AbortController()
    this.current = outer

    const selection = this.deps.selection()
    const provider = this.deps.providerFor(selection.provider)
    if (!provider) {
      throw new LlmError(
        'auth',
        `Add your ${LLM_CONFIG[selection.provider].label} API key in Settings > API keys.`
      )
    }
    const { model, fallbackFrom } = this.resolveModel(
      provider,
      selection,
      (req.images?.length ?? 0) + (req.documents?.length ?? 0) > 0
    )
    if (fallbackFrom) {
      this.deps.log?.info(`${fallbackFrom} can't read images; using ${model} for this request`)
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
      visionFallbackFrom: fallbackFrom,
      retries: 0
    }
    let output = ''
    let reported: LlmUsage | null = null

    const finish = (status: LlmUsageEntry['status'], error?: string) => {
      entry.durationMs = Date.now() - entry.startedAt
      entry.status = status
      entry.error = error
      if (reported) {
        entry.inputTokens = reported.inputTokens
        entry.outputTokens = reported.outputTokens
        entry.estimated = false
      } else {
        const inputText = req.system + req.messages.map((m) => m.content).join('\n')
        entry.inputTokens =
          estimateTokens(inputText) + (req.images?.length ?? 0) * IMAGE_TOKEN_ESTIMATE
        entry.outputTokens = estimateTokens(output)
      }
      this.usage.push(entry)
      if (this.current === outer) this.current = null
      req.onUsage?.({
        model,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        estimated: entry.estimated
      })
    }

    for (let attempt = 0; ; attempt++) {
      const attemptAbort = new AbortController()
      const onOuterAbort = () => attemptAbort.abort()
      outer.signal.addEventListener('abort', onOuterAbort, { once: true })
      let timedOut: string | null = null
      let gotFirstToken = false
      const timeout = (what: string) => () => {
        timedOut = what
        attemptAbort.abort()
      }
      let idleTimer = setTimeout(
        timeout('No response from the model in time'),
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
          system: req.system,
          messages: req.messages,
          ...(req.images?.length ? { images: req.images } : {}),
          ...(req.documents?.length ? { documents: req.documents } : {}),
          model,
          temperature: req.temperature ?? 0.3,
          maxTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
          signal: attemptAbort.signal,
          onUsage: (u) => {
            reported = u
          }
        })) {
          gotFirstToken = true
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

        if (!gotFirstToken && error.retryable && attempt < MAX_RETRIES) {
          const backoff = 500 * 2 ** attempt * (0.8 + this.random() * 0.4)
          const delay = Math.min(error.retryAfterMs ?? backoff, 20_000)
          entry.retries = attempt + 1
          this.deps.log?.warn(
            `${error.message}; retrying in ${Math.round(delay)} ms (${attempt + 1}/${MAX_RETRIES})`
          )
          try {
            await this.sleep(delay, outer.signal)
          } catch {
            finish('cancelled')
            throw new LlmError('aborted', 'Request cancelled')
          }
          continue
        }
        finish('error', error.message)
        throw error
      }
    }
  }
}
