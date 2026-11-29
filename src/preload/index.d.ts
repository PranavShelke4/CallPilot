import type { CallPilotBridge } from '../shared/ipc'

declare global {
  interface Window {
    callpilot: CallPilotBridge
  }
}

export {}
