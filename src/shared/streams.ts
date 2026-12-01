/**
 * High-frequency streams over MessagePorts (audio frames, transcript updates, answer tokens).
 *
 * Ordinary IPC (`invoke` / `on`) costs a main-process IPC dispatch per message. A stream is a
 * dedicated MessageChannel between main and one window: the renderer opens it once
 * (`window.callpilot.stream(name)`), main hands it a MessagePort, and messages then flow over
 * the port directly.
 *
 * Both sides wrap their port with `createStreamEndpoint()` below, so they share one API:
 * `{ port, post(data), onMessage(cb), close() }`.
 *
 * Keep this file free of runtime dependencies: it is bundled into the sandboxed preload.
 */
import type { AudioChunk, AudioLevel } from './audio'
import type { AssistEvent } from './assist'
import type { TranscriptUpdate } from './transcript'

/** What each stream carries. */
export interface StreamMap {
  /** Audio worker -> main: system audio ("Them"), 40 ms PCM16 frames (25 per second). */
  'audio:them': AudioChunk
  /** Audio worker -> main: microphone ("Me"), 40 ms PCM16 frames (25 per second). */
  'audio:me': AudioChunk
  /** Audio worker -> main: each source's RMS/peak every 50 ms. */
  'audio:level': AudioLevel
  /** Main -> overlay: level of each capture every 50 ms (the meters). */
  level: AudioLevel
  /** Main -> windows: transcript segments (partials and finals). */
  transcript: TranscriptUpdate
  /** Main -> windows: answer lifecycle and streamed tokens. */
  assist: AssistEvent
}

export type StreamName = keyof StreamMap

/** Which way each stream flows. */
export const STREAM_DIRECTION: { readonly [N in StreamName]: 'toMain' | 'toRenderer' } = {
  'audio:them': 'toMain',
  'audio:me': 'toMain',
  'audio:level': 'toMain',
  level: 'toRenderer',
  transcript: 'toRenderer',
  assist: 'toRenderer'
}

export const STREAM_NAMES = Object.keys(STREAM_DIRECTION) as readonly StreamName[]

/** Main -> preload: carries the MessagePort for a stream (preload-internal, not an event). */
export const STREAM_PORT_CHANNEL = 'stream:port'

/** Streams only the hidden audio worker may open (and the only ones it may open). */
export const AUDIO_WORKER_STREAMS: readonly StreamName[] = ['audio:them', 'audio:me', 'audio:level']

export function isStreamName(value: unknown): value is StreamName {
  return typeof value === 'string' && (STREAM_NAMES as readonly string[]).includes(value)
}

/** The minimum a port needs: Electron's MessagePortMain and the DOM MessagePort both fit. */
export interface PortAdapter {
  post(data: unknown): void
  /** Called once; deliver every incoming message's data to `cb`. */
  listen(cb: (data: unknown) => void): void
  start(): void
  close(): void
}

export type StreamListener<N extends StreamName> = (data: StreamMap[N]) => void

/** One end of a stream. */
export interface StreamEndpoint<N extends StreamName, P = unknown> {
  readonly name: N
  /** The underlying port (MessagePortMain in main, MessagePort in the preload). */
  readonly port: P
  post(data: StreamMap[N]): void
  /** Subscribe; returns an unsubscribe function. Messages queue until the first subscriber. */
  onMessage(cb: StreamListener<N>): () => void
  close(): void
  readonly closed: boolean
}

export interface StreamEndpointOptions<N extends StreamName> {
  /**
   * Check incoming data (main checks everything a renderer sends). Return null to drop the
   * message; `onInvalid` is told why.
   */
  validate?: (data: unknown) => StreamMap[N] | null
  onInvalid?: (data: unknown) => void
  /** Called after each delivered message and each post (for message-rate counters). */
  onTraffic?: (direction: 'in' | 'out') => void
}

/** Wraps a port as a typed stream endpoint. */
export function createStreamEndpoint<N extends StreamName, P>(
  name: N,
  port: P,
  adapter: PortAdapter,
  options: StreamEndpointOptions<N> = {}
): StreamEndpoint<N, P> {
  const listeners = new Set<StreamListener<N>>()
  // Messages that arrive before anyone subscribes (some ports start delivering on their own).
  const early: StreamMap[N][] = []
  let started = false
  let closed = false

  adapter.listen((raw) => {
    if (closed) return
    const data = options.validate ? options.validate(raw) : (raw as StreamMap[N])
    if (data === null) {
      options.onInvalid?.(raw)
      return
    }
    options.onTraffic?.('in')
    if (listeners.size === 0) {
      if (early.length < MAX_EARLY) early.push(data)
      return
    }
    deliver(data)
  })

  function deliver(data: StreamMap[N]): void {
    for (const cb of listeners) {
      try {
        cb(data)
      } catch (error) {
        // One failing listener must not stop the others (or the stream).
        console.error(`Stream "${name}" listener failed`, error)
      }
    }
  }

  return {
    name,
    port,
    get closed() {
      return closed
    },
    post(data) {
      if (closed) return
      adapter.post(data)
      options.onTraffic?.('out')
    },
    onMessage(cb) {
      listeners.add(cb)
      if (!started && !closed) {
        started = true
        adapter.start() // queued messages are delivered from here on
      }
      if (early.length) for (const data of early.splice(0)) deliver(data)
      return () => listeners.delete(cb)
    },
    close() {
      if (closed) return
      closed = true
      listeners.clear()
      early.length = 0
      adapter.close()
    }
  }
}

/** Messages kept for a stream nobody has subscribed to yet. */
export const MAX_EARLY = 200

/** What `window.callpilot.stream(name)` returns in the renderer. */
export interface RendererStream<N extends StreamName> {
  post(data: StreamMap[N]): void
  onMessage(cb: StreamListener<N>): () => void
}
