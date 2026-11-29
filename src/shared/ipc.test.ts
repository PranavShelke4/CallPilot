import { describe, expect, it } from 'vitest'
import { INVOKE_CHANNELS, IpcChannels, isEventChannel, isInvokeChannel } from './ipc'

describe('IpcChannels', () => {
  const names = [...Object.values(IpcChannels.invoke), ...Object.values(IpcChannels.events)]

  it('has unique channel names', () => {
    expect(new Set(names).size).toBe(names.length)
  })

  it('uses the "scope:camelCaseAction" naming convention', () => {
    for (const name of names) {
      expect(name).toMatch(/^[a-z]+:[a-z][a-zA-Z]*$/)
    }
  })

  it('recognises only declared channels', () => {
    expect(INVOKE_CHANNELS).toContain('app:getVersion')
    expect(isInvokeChannel('app:getVersion')).toBe(true)
    expect(isInvokeChannel('fs:readFile')).toBe(false)
    expect(isInvokeChannel(42)).toBe(false)
    expect(isEventChannel('app:getVersion')).toBe(false)
  })
})
