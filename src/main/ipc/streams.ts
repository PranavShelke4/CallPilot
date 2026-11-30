/**
 * Main side of the MessagePort streams (see src/shared/streams.ts).
 *
 * A window opens a stream with the `stream:open` invoke channel; `openStream()` creates a
 * MessageChannelMain, keeps one end and sends the other to that window's preload. One stream
 * per window and name: reopening (e.g. after a reload) replaces the old one, and closing the
 * window closes it.
 *
 *   broadcast(name, data)   main -> every window that opened `name`
 *   onStream(name, cb)      renderer -> main messages from any window
 */
import { MessageChannelMain, type MessagePortMain, type WebContents } from 'electron'
import {
  createStreamEndpoint,
  STREAM_PORT_CHANNEL,
  type StreamEndpoint,
  type StreamEndpointOptions,
  type StreamListener,
  type StreamMap,
  type StreamName
} from '@shared/streams'
import { createLogger } from '../logger'
import { ipcStats } from './stats'

const log = createLogger('stream')

type MainStream<N extends StreamName> = StreamEndpoint<N, MessagePortMain>

const open = new Map<StreamName, Map<number, MainStream<StreamName>>>()
const incoming = new Map<StreamName, Set<StreamListener<StreamName>>>()
const validators: { [N in StreamName]?: (data: unknown) => StreamMap[N] | null } = {}

/** Main-side check for messages a renderer sends on `name`. */
export function setStreamValidator<N extends StreamName>(
  name: N,
  validate: (data: unknown) => StreamMap[N] | null
): void {
  ;(validators as Record<string, unknown>)[name] = validate
}

/** Wraps a MessagePortMain as a stream endpoint (exported for tests). */
export function createStream<N extends StreamName>(
  name: N,
  port: MessagePortMain,
  options: StreamEndpointOptions<N> = {}
): MainStream<N> {
  return createStreamEndpoint(
    name,
    port,
    {
      post: (data) => port.postMessage(data),
      listen: (cb) => port.on('message', (event) => cb(event.data)),
      start: () => port.start(),
      close: () => port.close()
    },
    options
  )
}

/** Creates the stream `name` for `target` and sends it the renderer's port. */
export function openStream<N extends StreamName>(name: N, target: WebContents): MainStream<N> {
  const { port1, port2 } = new MessageChannelMain()
  const validate = validators[name] as ((data: unknown) => StreamMap[N] | null) | undefined
  let invalidLogged = false
  const stream = createStream(name, port1, {
    ...(validate ? { validate } : {}),
    onInvalid: () => {
      if (!invalidLogged) log.warn(`Dropped an invalid "${name}" message`)
      invalidLogged = true
    },
    onTraffic: (direction) => {
      if (direction === 'in') ipcStats.streamIn++
      else ipcStats.streamOut++
    }
  })

  let byWindow = open.get(name)
  if (!byWindow) {
    byWindow = new Map()
    open.set(name, byWindow)
  }
  const id = target.id
  byWindow.get(id)?.close() // a reload reopens: replace the old stream
  byWindow.set(id, stream as MainStream<StreamName>)

  stream.onMessage((data) => {
    for (const cb of incoming.get(name) ?? []) cb(data)
  })
  port1.on('close', () => forget(name, id, stream as MainStream<StreamName>))
  if (!destroyHooked.has(id)) {
    destroyHooked.add(id)
    target.once('destroyed', () => {
      destroyHooked.delete(id)
      for (const [n, streams] of open) {
        const s = streams.get(id)
        if (s) {
          s.close()
          forget(n, id, s)
        }
      }
    })
  }

  target.postMessage(STREAM_PORT_CHANNEL, { name }, [port2])
  return stream
}

const destroyHooked = new Set<number>()

function forget(name: StreamName, id: number, stream: MainStream<StreamName>): void {
  const byWindow = open.get(name)
  if (byWindow?.get(id) === stream) byWindow.delete(id)
}

/** Sends `data` to every window that opened `name`. */
export function broadcast<N extends StreamName>(name: N, data: StreamMap[N]): void {
  for (const stream of open.get(name)?.values() ?? []) {
    if (!stream.closed) stream.post(data)
  }
}

/** Runs `cb` for every message a renderer sends on `name`. Returns an unsubscribe function. */
export function onStream<N extends StreamName>(name: N, cb: StreamListener<N>): () => void {
  let set = incoming.get(name)
  if (!set) {
    set = new Set()
    incoming.set(name, set)
  }
  set.add(cb as StreamListener<StreamName>)
  return () => set.delete(cb as StreamListener<StreamName>)
}

/** Open streams per name (tests and diagnostics). */
export function openStreamCount(name: StreamName): number {
  return open.get(name)?.size ?? 0
}
