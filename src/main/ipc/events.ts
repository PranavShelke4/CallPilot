import type { WebContents } from 'electron'
import type { IpcEventChannel, IpcEventPayload } from '@shared/ipc'
import { ipcStats } from './stats'

/** Typed main -> renderer push. The renderer receives it via `window.callpilot.on()`. */
export function sendEvent<C extends IpcEventChannel>(
  target: WebContents,
  channel: C,
  payload: IpcEventPayload<C>
): void {
  if (target.isDestroyed()) return
  ipcStats.events++
  target.send(channel, payload)
}
