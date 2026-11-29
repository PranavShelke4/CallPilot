import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallPilotBridge, IpcInvokeChannel } from '@shared/ipc'
import { useAppInfoStore } from './appInfo'

function stubBridge(responses: Partial<Record<IpcInvokeChannel, () => Promise<unknown>>>): void {
  const callpilot = {
    invoke: (channel: IpcInvokeChannel) =>
      responses[channel]?.() ?? Promise.reject(new Error(`unexpected ${channel}`)),
    on: vi.fn(() => () => {}),
    off: vi.fn()
  } as unknown as CallPilotBridge
  vi.stubGlobal('window', { callpilot })
}

describe('useAppInfoStore', () => {
  beforeEach(() => {
    useAppInfoStore.setState({ info: null, version: null, status: 'idle' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('loads app info and version through the bridge', async () => {
    stubBridge({
      'app:getInfo': async () => ({ name: 'CallPilot', platform: 'win32', packaged: false }),
      'app:getVersion': async () => ({ version: '0.1.0' })
    })

    await useAppInfoStore.getState().load()

    expect(useAppInfoStore.getState()).toMatchObject({
      status: 'ready',
      version: '0.1.0',
      info: { name: 'CallPilot', platform: 'win32' }
    })
  })

  it('sets status to error when a bridge call fails', async () => {
    stubBridge({
      'app:getInfo': async () => ({ name: 'CallPilot', platform: 'win32' }),
      'app:getVersion': async () => {
        throw new Error('boom')
      }
    })

    await useAppInfoStore.getState().load()

    expect(useAppInfoStore.getState().status).toBe('error')
  })
})
