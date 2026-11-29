/**
 * Deepgram live transcription over its streaming WebSocket API (v1/listen, Nova-3).
 * One provider = one connection = one audio source.
 *
 * Resilience:
 *   - reconnects with exponential backoff (1s, 2s, 4s ... 30s) when the socket drops
 *   - buffers up to 30 s of audio while disconnected and sends it after reconnecting
 *   - sends {"type":"KeepAlive"} during silence (the voice gate sends nothing then;
 *     Deepgram closes idle connections after ~10 s)
 *   - an invalid API key (HTTP 401/403 on connect) is fatal: no retry loop
 *
 * Deepgram's timestamps restart at 0 on every connection and only cover the audio
 * actually sent (silence removed by the voice gate); AudioClock maps them back to
 * wall-clock time.
 */
import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { AUDIO_SAMPLE_RATE } from '@shared/audio'
import { backoffDelay } from '../../audio/backoff'
import { AudioClock } from '../audioClock'
import type { SttEvents, SttProvider, SttStartOptions } from '../types'
import {
  buildListenUrl,
  CLOSE_STREAM,
  FINALIZE,
  KEEP_ALIVE,
  parseDeepgramMessage
} from './protocol'

/** The parts of a `ws` WebSocket the provider uses (so tests can fake it). */
export interface SocketLike {
  readonly readyState: number
  send(data: string | Buffer): void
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

export interface DeepgramDeps {
  createSocket?: SocketFactory
  /** Override the endpoint (tests, proxies). */
  baseUrl?: string
  random?: () => number
  log?: { info(m: string): void; warn(m: string): void }
}

const OPEN = 1
export const KEEP_ALIVE_MS = 4000
export const MAX_BUFFER_SECONDS = 30
/** A connection that stays up this long resets the backoff. */
export const STABLE_CONNECTION_MS = 30_000
const CLOSE_TIMEOUT_MS = 3000

const defaultSocket: SocketFactory = (url, headers) =>
  new WebSocket(url, { headers, handshakeTimeout: 10_000 }) as unknown as SocketLike

function describeClose(code: number, reason: string): string {
  const detail = reason ? `: ${reason}` : ''
  if (code === 1008) return `Deepgram could not decode the audio (1008${detail})`
  if (code === 1011)
    return `Deepgram closed the connection (timeout or server error, 1011${detail})`
  if (code === 1006) return 'Lost the connection to Deepgram'
  return `Deepgram connection closed (${code}${detail})`
}

interface Buffered {
  pcm: Int16Array
  capturedAt: number
}

export class DeepgramProvider implements SttProvider {
  private readonly emitter = new EventEmitter()
  private readonly createSocket: SocketFactory
  private readonly clock = new AudioClock(AUDIO_SAMPLE_RATE)
  private socket: SocketLike | null = null
  private options: SttStartOptions | null = null
  private stopping = false
  private fatal = false
  private attempt = 0
  private buffer: Buffered[] = []
  private bufferedSamples = 0
  private droppedWarned = false
  private lastSendAt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private keepAliveTimer: ReturnType<typeof setInterval> | undefined
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  private onFirstOutcome: (() => void) | null = null

  constructor(
    private readonly apiKey: string,
    private readonly deps: DeepgramDeps = {}
  ) {
    this.createSocket = deps.createSocket ?? defaultSocket
    this.emitter.on('error', () => {}) // 'error' is an ordinary event here, never a throw
  }

  on<E extends keyof SttEvents>(event: E, cb: (payload: SttEvents[E]) => void): void {
    this.emitter.on(event, cb)
  }

  private emit<E extends keyof SttEvents>(event: E, payload: SttEvents[E]): void {
    this.emitter.emit(event, payload)
  }

  /** Resolves once connected, or after the first failed attempt (retries continue). */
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
    const url = buildListenUrl(
      {
        language: this.options.language,
        keyterms: this.options.keywords,
        sampleRate: AUDIO_SAMPLE_RATE
      },
      this.deps.baseUrl
    )
    this.emit('status', { state: 'connecting' })
    let socket: SocketLike
    try {
      socket = this.createSocket(url, { Authorization: `Token ${this.apiKey}` })
    } catch (error) {
      this.handleDrop(`Could not open a connection to Deepgram: ${(error as Error).message}`)
      return
    }
    this.socket = socket

    socket.on('open', () => {
      if (socket !== this.socket) return
      this.clock.reset()
      this.emit('status', { state: 'open' })
      this.deps.log?.info(`Deepgram ${this.options?.source}: connected`)
      this.flushBuffer()
      // Deepgram expects audio soon after opening; send 100 ms of silence if none is queued.
      if (this.clock.position === 0) {
        this.sendAudio(new Int16Array(AUDIO_SAMPLE_RATE / 10), Date.now())
      }
      this.keepAliveTimer = setInterval(() => this.keepAlive(), KEEP_ALIVE_MS)
      this.stableTimer = setTimeout(() => {
        this.attempt = 0
      }, STABLE_CONNECTION_MS)
      this.settleStart()
    })

    socket.on('message', (data, isBinary) => {
      if (socket !== this.socket || isBinary) return
      this.handleMessage(typeof data === 'string' ? data : data.toString('utf8'))
    })

    // HTTP error during the handshake (ws gives us the status code).
    socket.on('unexpected-response', (_req, res) => {
      if (socket !== this.socket) return
      const status = res.statusCode ?? 0
      if (status === 401 || status === 403) {
        this.fatal = true
        this.emit('error', {
          message: `Deepgram rejected the API key (HTTP ${status}). Check it in Settings > API keys.`,
          fatal: true
        })
      } else {
        this.emit('error', {
          message: `Deepgram refused the connection (HTTP ${status})`,
          fatal: false
        })
      }
      socket.terminate()
    })

    socket.on('error', (error) => {
      if (socket !== this.socket || this.fatal) return
      this.deps.log?.warn(`Deepgram ${this.options?.source}: ${error.message}`)
    })

    socket.on('close', (code, reason) => {
      if (socket !== this.socket) return
      this.clearConnectionTimers()
      this.socket = null
      if (this.stopping || this.fatal) {
        this.emit('status', { state: 'closed' })
        this.settleStart()
        return
      }
      this.handleDrop(describeClose(code, reason.toString('utf8')))
    })
  }

  private handleDrop(message: string): void {
    this.emit('error', { message, fatal: false })
    this.attempt++
    const retryInMs = backoffDelay(this.attempt, this.deps.random)
    this.deps.log?.warn(
      `Deepgram ${this.options?.source}: ${message}; retry ${this.attempt} in ${retryInMs} ms`
    )
    this.emit('status', { state: 'reconnecting', attempt: this.attempt, retryInMs })
    this.settleStart()
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => this.connect(), retryInMs)
  }

  private handleMessage(raw: string): void {
    const msg = parseDeepgramMessage(raw)
    switch (msg.type) {
      case 'Results': {
        const start = this.clock.toWall(msg.start)
        const end = this.clock.toWall(msg.end)
        if (msg.isFinal) {
          this.emit('final', {
            text: msg.transcript,
            start,
            end,
            confidence: msg.confidence,
            endOfUtterance: msg.speechFinal
          })
        } else if (msg.transcript) {
          this.emit('partial', { text: msg.transcript, start, end, confidence: msg.confidence })
        }
        break
      }
      case 'UtteranceEnd': {
        const at = this.clock.toWall(msg.lastWordEnd)
        this.emit('final', { text: '', start: at, end: at, confidence: 0, endOfUtterance: true })
        break
      }
      case 'Error':
        this.emit('error', { message: `Deepgram: ${msg.description}`, fatal: false })
        break
      default:
        break
    }
  }

  private sendAudio(pcm: Int16Array, capturedAt: number): void {
    const socket = this.socket
    if (!socket || socket.readyState !== OPEN) return
    socket.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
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
    if (this.socket?.readyState === OPEN) {
      this.sendAudio(chunk, at)
      return
    }
    // Not connected: queue it, keeping only the most recent MAX_BUFFER_SECONDS.
    this.buffer.push({ pcm: chunk, capturedAt: at })
    this.bufferedSamples += chunk.length
    while (
      this.bufferedSamples > MAX_BUFFER_SECONDS * AUDIO_SAMPLE_RATE &&
      this.buffer.length > 1
    ) {
      this.bufferedSamples -= this.buffer.shift()!.pcm.length
      if (!this.droppedWarned) {
        this.droppedWarned = true
        this.deps.log?.warn(
          `Deepgram ${this.options.source}: offline buffer full, dropping oldest audio`
        )
      }
    }
  }

  private keepAlive(): void {
    const socket = this.socket
    if (!socket || socket.readyState !== OPEN) return
    if (Date.now() - this.lastSendAt >= KEEP_ALIVE_MS - 100) {
      socket.send(KEEP_ALIVE)
      this.lastSendAt = Date.now()
    }
  }

  flush(): void {
    if (this.socket?.readyState === OPEN) this.socket.send(FINALIZE)
  }

  /** Flushes pending results (CloseStream), then closes. Buffered audio is discarded. */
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
      const timer = setTimeout(() => {
        socket.terminate()
        resolve()
      }, CLOSE_TIMEOUT_MS)
      socket.on('close', () => {
        clearTimeout(timer)
        resolve()
      })
      if (socket.readyState === OPEN) socket.send(CLOSE_STREAM)
      else socket.terminate()
    })
  }

  private clearConnectionTimers(): void {
    clearInterval(this.keepAliveTimer)
    clearTimeout(this.stableTimer)
    this.keepAliveTimer = undefined
    this.stableTimer = undefined
  }
}
