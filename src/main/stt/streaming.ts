/**
 * Shared WebSocket streaming engine for speech-to-text providers.
 *
 * Handles everything that isn't provider-specific:
 *   - connect, reconnect with exponential backoff (1s, 2s, 4s ... 30s)
 *   - buffering up to 30 s of audio while disconnected (or until the provider says it is
 *     ready) and replaying it
 *   - keep-alive during silence (the voice gate sends nothing then): a text message, a
 *     WebSocket ping, or a short burst of silent audio (Flux has no keep-alive message)
 *   - turn events (Flux): start / eager end / resumed / end of turn, times mapped to wall clock
 *   - mapping provider stream time back to wall-clock time (AudioClock)
 *   - graceful stop (provider's close message, wait for the final results)
 *   - fatal errors (invalid key etc.) stop without a retry loop
 *
 * Each provider supplies an SttAdapter: URL, auth headers, handshake, audio encoding,
 * message parsing and which errors are fatal.
 */
import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { AUDIO_SAMPLE_RATE } from '@shared/audio'
import { backoffDelay } from '../audio/backoff'
import { AudioClock } from './audioClock'
import type { SttEvents, SttProvider, SttStartOptions } from './types'

/** The parts of a `ws` WebSocket the engine uses (so tests can fake it). */
export interface SocketLike {
  readonly readyState: number
  send(data: string | Buffer): void
  ping(): void
  close(code?: number, reason?: string): void
  terminate(): void
  on(event: 'open', cb: () => void): unknown
  on(event: 'message', cb: (data: Buffer | string, isBinary: boolean) => void): unknown
  on(event: 'close', cb: (code: number, reason: Buffer) => void): unknown
  on(event: 'error', cb: (error: Error) => void): unknown
  on(
    event: 'unexpected-response',
    cb: (req: unknown, res: { statusCode?: number }) => void
  ): unknown
}

export type SocketFactory = (url: string, headers: Record<string, string>) => SocketLike

/** What an adapter can do on the current connection. */
export interface AdapterContext {
  /** Seconds of audio sent on this connection so far. */
  position(): number
  send(text: string): void
}

/** Times are stream seconds on the current connection; omitted = "now" (position). */
export type AdapterEvent =
  | { type: 'ready' }
  | {
      type: 'partial' | 'final'
      text: string
      start?: number | undefined
      end?: number | undefined
      confidence?: number | undefined
      endOfUtterance?: boolean | undefined
    }
  | { type: 'error'; message: string; fatal: boolean }
  /** The server has delivered everything after our close request: close the socket. */
  | { type: 'ended' }
  /** Model-based turn detection. Times are stream seconds (end = the last word's end). */
  | {
      type: 'turn'
      event: 'start' | 'eager' | 'resumed' | 'end'
      turnIndex: number
      transcript: string
      start?: number | undefined
      end?: number | undefined
      confidence?: number | undefined
      trigger?: string | undefined
    }

export type KeepAlive =
  | { kind: 'text'; message: string; everyMs: number }
  | { kind: 'ping'; everyMs: number }
  /** Send `ms` of silent audio (billed as audio, so keep it short). */
  | { kind: 'silence'; ms: number; everyMs: number }
  | null

export interface SttAdapter {
  /** Display name, e.g. "Deepgram". */
  readonly name: string
  readonly keepAlive: KeepAlive
  /** Send 100 ms of silence once the connection is ready (some services expect audio early). */
  readonly silenceOnReady: boolean
  /**
   * Shortest audio frame the service accepts, in ms (AssemblyAI: 50). Shorter capture frames
   * are joined until they reach it; a remainder is padded with silence on flush/close.
   */
  readonly minFrameMs?: number
  /**
   * Silence sent after the voice gate closes (flush), so a provider that detects the end of a
   * turn from the audio itself (Flux) hears the pause.
   */
  readonly flushSilenceMs?: number
  /**
   * Apply changed options (`keyterms` or `thresholds`) on the live connection; false = not
   * supported (they apply from the next connection).
   */
  configure?(opts: SttStartOptions, ctx: AdapterContext, change: 'keyterms' | 'thresholds'): boolean
  /** The connection closed (clear any timers the adapter keeps). */
  onClose?(): void
  url(opts: SttStartOptions, baseUrl?: string): string
  headers(apiKey: string): Record<string, string>
  /** New connection opened. Return true if audio may be sent right away. */
  onOpen(opts: SttStartOptions, ctx: AdapterContext): boolean
  /** Encodes one 16 kHz PCM16 chunk for the wire (null = nothing to send). */
  encodeAudio(pcm: Int16Array, ctx: AdapterContext): string | Buffer | null
  handleMessage(raw: string, ctx: AdapterContext): AdapterEvent[]
  /** Finish the current utterance now (the voice gate closed). */
  flush(ctx: AdapterContext): void
  /**
   * Ask the server to finish up before closing. Return true if the socket can be closed
   * right away; otherwise the engine waits for the server to close or an 'ended' event.
   */
  requestClose(ctx: AdapterContext): boolean
  /** Classify a socket close that we didn't ask for. */
  describeClose(code: number, reason: string): { message: string; fatal: boolean }
  /** Classify an HTTP error during the handshake. */
  describeHttpError?(status: number): { message: string; fatal: boolean }
}

/** What one connection authenticates with (CallPilot cloud: fetched per connection). */
export interface SttCredentials {
  apiKey: string
  /** Connect here instead of the provider (e.g. the CallPilot cloud proxy). */
  baseUrl?: string | undefined
  /**
   * A short-lived provider token: sent as `Authorization: Bearer` ('bearer') or as
   * `?token=` in the URL ('query'). Unset: the adapter's normal key header.
   */
  auth?: 'bearer' | 'query' | undefined
}

/** Thrown by `credentials()` when retrying can't help (e.g. out of credits). */
export class FatalCredentialsError extends Error {}

export interface StreamingDeps {
  createSocket?: SocketFactory
  /** Override the endpoint (tests, local servers). */
  baseUrl?: string
  /** Fetches credentials before every connection attempt (instead of the fixed key). */
  credentials?: () => Promise<SttCredentials>
  random?: () => number
  log?: { info(m: string): void; warn(m: string): void }
}

const OPEN = 1
export const MAX_BUFFER_SECONDS = 30
/** A connection that stays up this long resets the backoff. */
export const STABLE_CONNECTION_MS = 30_000
export const CLOSE_TIMEOUT_MS = 3000
/** An open socket whose session never becomes ready (no Begin/RecognitionStarted) is dropped. */
export const READY_TIMEOUT_MS = 10_000

const defaultSocket: SocketFactory = (url, headers) =>
  new WebSocket(url, { headers, handshakeTimeout: 10_000 }) as unknown as SocketLike

function defaultHttpError(name: string, status: number): { message: string; fatal: boolean } {
  if (status === 401 || status === 403) {
    return {
      message: `${name} rejected the API key (HTTP ${status}). Check it in Settings > API keys.`,
      fatal: true
    }
  }
  return { message: `${name} refused the connection (HTTP ${status})`, fatal: false }
}

interface Buffered {
  pcm: Int16Array
  capturedAt: number
}

export class StreamingSttProvider implements SttProvider {
  private readonly emitter = new EventEmitter()
  private readonly createSocket: SocketFactory
  private readonly clock = new AudioClock(AUDIO_SAMPLE_RATE)
  private socket: SocketLike | null = null
  private options: SttStartOptions | null = null
  private ready = false
  private stopping = false
  private fatal = false
  private attempt = 0
  private buffer: Buffered[] = []
  private bufferedSamples = 0
  private droppedWarned = false
  private lastSendAt = 0
  /** Frames held back until they add up to `adapter.minFrameMs`. */
  private pending: Int16Array[] = []
  private pendingSamples = 0
  private pendingAt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private keepAliveTimer: ReturnType<typeof setInterval> | undefined
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  private readyTimer: ReturnType<typeof setTimeout> | undefined
  private onFirstOutcome: (() => void) | null = null
  private readonly ctx: AdapterContext = {
    position: () => this.clock.position,
    send: (text) => {
      if (this.socket?.readyState === OPEN) {
        this.socket.send(text)
        this.lastSendAt = Date.now()
      }
    }
  }

  constructor(
    readonly adapter: SttAdapter,
    private readonly apiKey: string,
    private readonly deps: StreamingDeps = {}
  ) {
    this.createSocket = deps.createSocket ?? defaultSocket
    this.emitter.on('error', () => {}) // 'error' is an ordinary event here, never a throw
  }

  private get label(): string {
    return `${this.adapter.name} ${this.options?.source ?? ''}`.trim()
  }

  on<E extends keyof SttEvents>(event: E, cb: (payload: SttEvents[E]) => void): void {
    this.emitter.on(event, cb)
  }

  private lastState: SttEvents['status']['state'] | null = null

  private emit<E extends keyof SttEvents>(event: E, payload: SttEvents[E]): void {
    if (event === 'status') {
      const state = (payload as SttEvents['status']).state
      if (state === 'closed' && this.lastState === 'closed') return // report once
      this.lastState = state
    }
    this.emitter.emit(event, payload)
  }

  /** Resolves once ready to stream, or after the first failure (retries continue). */
  start(opts: SttStartOptions): Promise<void> {
    this.options = opts
    this.stopping = false
    this.fatal = false
    this.attempt = 0
    return new Promise((resolve) => {
      this.onFirstOutcome = resolve
      this.connect()
    })
  }

  private settleStart(): void {
    this.onFirstOutcome?.()
    this.onFirstOutcome = null
  }

  private connect(): void {
    if (!this.options || this.stopping) return
    this.ready = false
    this.emit('status', { state: 'connecting' })
    if (!this.deps.credentials) {
      this.open({ apiKey: this.apiKey })
      return
    }
    this.deps.credentials().then(
      (credentials) => this.open(credentials),
      (error: unknown) => {
        if (this.stopping) return
        const message = error instanceof Error ? error.message : String(error)
        if (error instanceof FatalCredentialsError) {
          this.fatal = true
          this.emit('error', { message, fatal: true })
          this.emit('status', { state: 'closed' })
          this.settleStart()
          return
        }
        this.handleDrop(`${this.adapter.name}: ${message}`)
      }
    )
  }

  private open(credentials: SttCredentials): void {
    if (!this.options || this.stopping) return
    let url = this.adapter.url(this.options, credentials.baseUrl ?? this.deps.baseUrl)
    let headers = this.adapter.headers(credentials.apiKey)
    if (credentials.auth === 'bearer') {
      headers = { Authorization: `Bearer ${credentials.apiKey}` }
    } else if (credentials.auth === 'query') {
      const withToken = new URL(url)
      withToken.searchParams.set('token', credentials.apiKey)
      url = withToken.toString()
      headers = {}
    }
    let socket: SocketLike
    try {
      socket = this.createSocket(url, headers)
    } catch (error) {
      this.handleDrop(`Could not connect to ${this.adapter.name}: ${(error as Error).message}`)
      return
    }
    this.socket = socket

    socket.on('open', () => {
      if (socket !== this.socket || !this.options) return
      this.clock.reset()
      this.emit('status', { state: 'open' })
      this.deps.log?.info(`${this.label}: connected`)
      this.startKeepAlive()
      this.stableTimer = setTimeout(() => {
        this.attempt = 0
      }, STABLE_CONNECTION_MS)
      if (this.adapter.onOpen(this.options, this.ctx)) {
        this.becomeReady()
      } else {
        this.readyTimer = setTimeout(() => {
          if (socket !== this.socket || this.ready) return
          this.deps.log?.warn(`${this.label}: the session did not start in time`)
          socket.terminate() // handled as a drop: reconnect with backoff
        }, READY_TIMEOUT_MS)
      }
    })

    socket.on('message', (data, isBinary) => {
      if (socket !== this.socket || isBinary) return
      const raw = typeof data === 'string' ? data : data.toString('utf8')
      for (const event of this.adapter.handleMessage(raw, this.ctx)) this.handleEvent(event)
    })

    socket.on('unexpected-response', (_req, res) => {
      if (socket !== this.socket) return
      const status = res.statusCode ?? 0
      const { message, fatal } =
        this.adapter.describeHttpError?.(status) ?? defaultHttpError(this.adapter.name, status)
      if (fatal) this.fatal = true
      this.emit('error', { message, fatal })
      socket.terminate()
    })

    socket.on('error', (error) => {
      if (socket !== this.socket || this.fatal) return
      this.deps.log?.warn(`${this.label}: ${error.message}`)
    })

    socket.on('close', (code, reason) => {
      if (socket !== this.socket) return
      this.clearConnectionTimers()
      this.adapter.onClose?.()
      this.socket = null
      this.ready = false
      if (this.stopping || this.fatal) {
        this.emit('status', { state: 'closed' })
        this.settleStart()
        return
      }
      const { message, fatal } = this.adapter.describeClose(code, reason.toString('utf8'))
      if (fatal) {
        this.fatal = true
        this.emit('error', { message, fatal: true })
        this.emit('status', { state: 'closed' })
        this.settleStart()
        return
      }
      this.handleDrop(message)
    })
  }

  private becomeReady(): void {
    if (this.ready) return
    this.ready = true
    clearTimeout(this.readyTimer)
    this.pending = [] // a remainder from a previous connection is not replayed
    this.pendingSamples = 0
    this.flushBuffer()
    if (this.adapter.silenceOnReady && this.clock.position === 0) {
      this.sendAudio(new Int16Array(AUDIO_SAMPLE_RATE / 10), Date.now())
    }
    this.settleStart()
  }

  private handleEvent(event: AdapterEvent): void {
    switch (event.type) {
      case 'ready':
        this.becomeReady()
        break
      case 'partial':
      case 'final': {
        const now = this.clock.position
        const start = this.clock.toWall(event.start ?? now)
        const end = this.clock.toWall(event.end ?? now)
        const base = {
          text: event.text,
          start,
          end: Math.max(start, end),
          confidence: event.confidence ?? 0
        }
        if (event.type === 'final') {
          this.emit('final', { ...base, endOfUtterance: event.endOfUtterance ?? false })
        } else if (event.text) {
          this.emit('partial', base)
        }
        break
      }
      case 'error':
        if (event.fatal) this.fatal = true
        this.emit('error', { message: event.message, fatal: event.fatal })
        if (event.fatal) this.socket?.close(1000)
        break
      case 'ended':
        this.socket?.close(1000)
        break
      case 'turn':
        this.emitTurn(event)
        break
    }
  }

  private emitTurn(event: Extract<AdapterEvent, { type: 'turn' }>): void {
    const now = this.clock.position
    const start = this.clock.toWall(event.start ?? now)
    const speechEnd = Math.max(start, this.clock.toWall(event.end ?? now))
    const { turnIndex, transcript } = event
    switch (event.event) {
      case 'start':
        this.emit('startOfTurn', { turnIndex, start })
        break
      case 'eager':
        this.emit('eagerEndOfTurn', { turnIndex, transcript, start, speechEnd })
        break
      case 'resumed':
        this.emit('turnResumed', { turnIndex })
        break
      case 'end':
        this.emit('endOfTurn', {
          turnIndex,
          transcript,
          start,
          speechEnd,
          eotReceivedAt: Date.now(),
          trigger: event.trigger ?? 'model',
          confidence: event.confidence ?? 0
        })
        break
    }
  }

  private handleDrop(message: string): void {
    this.emit('error', { message, fatal: false })
    this.attempt++
    const retryInMs = backoffDelay(this.attempt, this.deps.random)
    this.deps.log?.warn(`${this.label}: ${message}; retry ${this.attempt} in ${retryInMs} ms`)
    this.emit('status', { state: 'reconnecting', attempt: this.attempt, retryInMs })
    this.settleStart()
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => this.connect(), retryInMs)
  }

  private get minFrameSamples(): number {
    return Math.ceil(((this.adapter.minFrameMs ?? 0) * AUDIO_SAMPLE_RATE) / 1000)
  }

  private sendAudio(pcm: Int16Array, capturedAt: number): void {
    const min = this.minFrameSamples
    if (pcm.length >= min && this.pendingSamples === 0) {
      this.sendFrame(pcm, capturedAt)
      return
    }
    if (this.pendingSamples === 0) this.pendingAt = capturedAt
    this.pending.push(pcm)
    this.pendingSamples += pcm.length
    if (this.pendingSamples >= min) this.sendPending(false)
  }

  /** Sends the held-back frames as one; `pad` fills a short remainder with silence. */
  private sendPending(pad: boolean): void {
    if (this.pendingSamples === 0) return
    const out = new Int16Array(
      pad ? Math.max(this.pendingSamples, this.minFrameSamples) : this.pendingSamples
    )
    let at = 0
    for (const part of this.pending) {
      out.set(part, at)
      at += part.length
    }
    this.pending = []
    this.pendingSamples = 0
    this.sendFrame(out, this.pendingAt)
  }

  private sendFrame(pcm: Int16Array, capturedAt: number): void {
    const socket = this.socket
    if (!socket || socket.readyState !== OPEN || !this.ready) return
    const frame = this.adapter.encodeAudio(pcm, this.ctx)
    if (frame !== null) socket.send(frame)
    this.clock.record(capturedAt, pcm.length)
    this.lastSendAt = Date.now()
  }

  private flushBuffer(): void {
    const queued = this.buffer
    this.buffer = []
    this.bufferedSamples = 0
    this.droppedWarned = false
    for (const item of queued) this.sendAudio(item.pcm, item.capturedAt)
  }

  pushAudio(chunk: Int16Array, capturedAt?: number): void {
    if (this.fatal || this.stopping || !this.options) return
    const at = capturedAt ?? Date.now() - (chunk.length / AUDIO_SAMPLE_RATE) * 1000
    if (this.ready && this.socket?.readyState === OPEN) {
      this.sendAudio(chunk, at)
      return
    }
    // Not ready: queue it, keeping only the most recent MAX_BUFFER_SECONDS.
    this.buffer.push({ pcm: chunk, capturedAt: at })
    this.bufferedSamples += chunk.length
    while (
      this.bufferedSamples > MAX_BUFFER_SECONDS * AUDIO_SAMPLE_RATE &&
      this.buffer.length > 1
    ) {
      this.bufferedSamples -= this.buffer.shift()!.pcm.length
      if (!this.droppedWarned) {
        this.droppedWarned = true
        this.deps.log?.warn(`${this.label}: offline buffer full, dropping oldest audio`)
      }
    }
  }

  private startKeepAlive(): void {
    const keepAlive = this.adapter.keepAlive
    if (!keepAlive) return
    this.keepAliveTimer = setInterval(() => {
      const socket = this.socket
      if (!socket || socket.readyState !== OPEN) return
      if (Date.now() - this.lastSendAt < keepAlive.everyMs - 100) return
      if (keepAlive.kind === 'text') socket.send(keepAlive.message)
      else if (keepAlive.kind === 'silence') {
        if (!this.ready) return
        this.sendAudio(new Int16Array((keepAlive.ms * AUDIO_SAMPLE_RATE) / 1000), Date.now())
        this.sendPending(true)
      } else socket.ping()
      this.lastSendAt = Date.now()
    }, keepAlive.everyMs)
  }

  flush(): void {
    if (this.ready && this.socket?.readyState === OPEN) {
      const silenceMs = this.adapter.flushSilenceMs ?? 0
      if (silenceMs > 0) {
        this.sendAudio(new Int16Array((silenceMs * AUDIO_SAMPLE_RATE) / 1000), Date.now())
      }
      this.sendPending(true)
      this.adapter.flush(this.ctx)
    }
  }

  updateKeywords(keywords: string[]): boolean {
    return this.reconfigure({ keywords }, 'keyterms')
  }

  updateTurnSensitivity(turnSensitivity: number): boolean {
    return this.reconfigure({ turnSensitivity }, 'thresholds')
  }

  private reconfigure(patch: Partial<SttStartOptions>, change: 'keyterms' | 'thresholds'): boolean {
    if (!this.options) return false
    this.options = { ...this.options, ...patch }
    if (!this.ready || this.socket?.readyState !== OPEN || !this.adapter.configure) return false
    return this.adapter.configure(this.options, this.ctx, change)
  }

  /** Asks the server for its final results, then closes. Buffered audio is discarded. */
  async stop(): Promise<void> {
    this.stopping = true
    clearTimeout(this.reconnectTimer)
    this.buffer = []
    this.bufferedSamples = 0
    const socket = this.socket
    if (!socket) {
      this.clearConnectionTimers()
      this.emit('status', { state: 'closed' })
      this.settleStart()
      return
    }
    await new Promise<void>((resolve) => {
      // No answer in time: terminate. Resolve on the close event either way, so the
      // provider reports "closed" before stop() returns.
      const timer = setTimeout(() => socket.terminate(), CLOSE_TIMEOUT_MS)
      socket.on('close', () => {
        clearTimeout(timer)
        resolve()
      })
      if (socket.readyState === OPEN && this.ready) {
        this.sendPending(true)
        if (this.adapter.requestClose(this.ctx)) socket.close(1000)
      } else {
        socket.terminate()
      }
    })
  }

  private clearConnectionTimers(): void {
    clearInterval(this.keepAliveTimer)
    clearTimeout(this.stableTimer)
    clearTimeout(this.readyTimer)
    this.keepAliveTimer = undefined
    this.stableTimer = undefined
  }
}
