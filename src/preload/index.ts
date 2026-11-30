/**
 * Preload: the only bridge between the sandboxed renderer and the main process.
 *
 * Exposes `window.callpilot = { invoke, on, off }`, typed against src/shared/ipc.ts.
 *
 * Rules:
 * - Only channels declared in `IpcChannels` get through. Anything else is rejected
 *   here, before it reaches main. Main validates payloads again with zod.
 * - Never expose `ipcRenderer` or the raw `IpcRendererEvent`. Listeners receive
 *   only the payload.
 * - Runs with sandbox: true, so only `electron` is available at runtime. Keep imports
 *   to `electron` and dependency-free shared code.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { BRIDGE_KEY } from '@shared/constants'
import {
  createStreamEndpoint,
  isStreamName,
  STREAM_PORT_CHANNEL,
  type RendererStream,
  type StreamEndpoint,
  type StreamListener,
  type StreamName
} from '@shared/streams'
import {
  IpcChannels,
  isEventChannel,
  isInvokeChannel,
  type CallPilotBridge,
  type IpcEventChannel,
  type IpcEventListener,
  type IpcInvokeArgs,
  type IpcInvokeChannel,
  type IpcResponse
} from '@shared/ipc'

type RawListener = (event: IpcRendererEvent, payload: unknown) => void

// Maps each renderer listener to the wrapper registered with ipcRenderer, so off() can remove it.
const listeners = new Map<IpcEventChannel, Map<IpcEventListener<IpcEventChannel>, RawListener>>()

function invoke<C extends IpcInvokeChannel>(
  channel: C,
  ...args: IpcInvokeArgs<C>
): Promise<IpcResponse<C>> {
  if (!isInvokeChannel(channel)) {
    return Promise.reject(new Error(`Unknown IPC channel: ${String(channel)}`))
  }
  return ipcRenderer.invoke(channel, args[0]) as Promise<IpcResponse<C>>
}

function off<C extends IpcEventChannel>(channel: C, listener: IpcEventListener<C>): void {
  const byListener = listeners.get(channel)
  const wrapped = byListener?.get(listener as IpcEventListener<IpcEventChannel>)
  if (!byListener || !wrapped) return
  ipcRenderer.removeListener(channel, wrapped)
  byListener.delete(listener as IpcEventListener<IpcEventChannel>)
  if (byListener.size === 0) listeners.delete(channel)
}

function on<C extends IpcEventChannel>(channel: C, listener: IpcEventListener<C>): () => void {
  if (!isEventChannel(channel)) {
    // Never subscribe to an unknown channel, but don't break the page either (e.g. a page
    // newer than this preload in development): warn and hand back a no-op.
    console.warn(`Unknown IPC event channel: ${String(channel)}`)
    return () => {}
  }
  const key = listener as IpcEventListener<IpcEventChannel>
  let byListener = listeners.get(channel)
  if (!byListener) {
    byListener = new Map()
    listeners.set(channel, byListener)
  }
  if (!byListener.has(key)) {
    const wrapped: RawListener = (_event, payload) => key(payload as never)
    byListener.set(key, wrapped)
    ipcRenderer.on(channel, wrapped)
  }
  return () => off(channel, listener)
}

// --- MessagePort streams (src/shared/streams.ts) ------------------------------------------

/** The DOM MessagePort the preload receives (typed here: this file builds without DOM types). */
interface DomPort {
  postMessage(data: unknown): void
  addEventListener(type: 'message', cb: (message: { data: unknown }) => void): void
  start(): void
  close(): void
}

interface PreloadStream {
  endpoint: StreamEndpoint<StreamName, DomPort> | null
  /** Posted before the port arrived (sent once it does). */
  queue: unknown[]
  listeners: Set<StreamListener<StreamName>>
  /** Unsubscribe functions of `listeners` on the current endpoint. */
  attached: Map<StreamListener<StreamName>, () => void>
}

const streams = new Map<StreamName, PreloadStream>()

// Main answers `stream:open` by posting the port on this channel.
ipcRenderer.on(STREAM_PORT_CHANNEL, (event, info: { name?: unknown }) => {
  const port = event.ports[0] as unknown as DomPort | undefined
  const state = isStreamName(info?.name) ? streams.get(info.name) : undefined
  if (!port || !state) {
    port?.close()
    return
  }
  state.endpoint?.close()
  const endpoint = createStreamEndpoint(info.name as StreamName, port, {
    post: (data) => port.postMessage(data),
    listen: (cb) => {
      // addEventListener (unlike onmessage) doesn't start the port: messages wait for start().
      port.addEventListener('message', (message: { data: unknown }) => cb(message.data))
    },
    start: () => port.start(),
    close: () => port.close()
  })
  state.endpoint = endpoint
  state.attached.clear()
  for (const cb of state.listeners) state.attached.set(cb, endpoint.onMessage(cb))
  for (const data of state.queue.splice(0)) endpoint.post(data as never)
})

function stream<N extends StreamName>(name: N): RendererStream<N> {
  if (!isStreamName(name)) throw new Error(`Unknown stream: ${String(name)}`)
  let state = streams.get(name)
  if (!state) {
    state = { endpoint: null, queue: [], listeners: new Set(), attached: new Map() }
    streams.set(name, state)
    ipcRenderer.invoke(IPC_STREAM_OPEN, { name }).catch((error: unknown) => {
      console.error(`Could not open the "${name}" stream`, error)
    })
  }
  const s = state
  return {
    post(data) {
      if (s.endpoint) s.endpoint.post(data as never)
      else if (s.queue.length < MAX_QUEUED) s.queue.push(data)
    },
    onMessage(cb) {
      const key = cb as StreamListener<StreamName>
      s.listeners.add(key)
      if (s.endpoint && !s.attached.has(key)) s.attached.set(key, s.endpoint.onMessage(key))
      return () => {
        s.listeners.delete(key)
        s.attached.get(key)?.()
        s.attached.delete(key)
      }
    }
  }
}

/** Messages kept while a stream's port is on its way (about 5 s of audio). */
const MAX_QUEUED = 100
const IPC_STREAM_OPEN = IpcChannels.invoke.StreamOpen

const bridge: CallPilotBridge = { invoke, on, off, stream }

contextBridge.exposeInMainWorld(BRIDGE_KEY, bridge)
