import type { WebContents } from 'electron'
import type { IpcEventChannel, IpcEventPayload } from '@shared/ipc'

/** Typed main -> renderer push. The renderer receives it via `window.callpilot.on()`. */
export function sendEvent<C extends IpcEventChannel>(
  target: WebContents,
  channel: C,
  payload: IpcEventPayload<C>
): void {
  if (!target.isDestroyed()) target.send(channel, payload)
}
