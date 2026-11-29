import { describe, expectTypeOf, it } from 'vitest'
import type { CallPilotBridge, IpcInvokeChannel, IpcResponse } from './ipc'

// Compile-time checks for the bridge typing. `npm run typecheck` fails if they break.
describe('CallPilotBridge typing', () => {
  it('infers response types per channel', () => {
    expectTypeOf<IpcResponse<'app:getVersion'>>().toEqualTypeOf<{ version: string }>()
    expectTypeOf<ReturnType<CallPilotBridge['invoke']>>().toExtend<Promise<unknown>>()
  })

  it('only accepts declared channels and payloads', () => {
    // Never called: only type-checked.
    const typed = (bridge: CallPilotBridge) => {
      void bridge.invoke('app:getVersion')
      // @ts-expect-error unknown channel
      void bridge.invoke('fs:readFile')
      // @ts-expect-error no payload allowed for app:getVersion
      void bridge.invoke('app:getVersion', { evil: true })
    }
    expectTypeOf(typed).toBeFunction()
    expectTypeOf<'app:getVersion'>().toExtend<IpcInvokeChannel>()
  })
})
