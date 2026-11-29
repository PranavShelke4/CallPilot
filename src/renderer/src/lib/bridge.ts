import type { CallPilotBridge } from '@shared/ipc'

/** The preload API. The only way the renderer talks to the main process. */
export function bridge(): CallPilotBridge {
  return window.callpilot
}
