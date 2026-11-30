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

const bridge: CallPilotBridge = { invoke, on, off }

contextBridge.exposeInMainWorld(BRIDGE_KEY, bridge)
