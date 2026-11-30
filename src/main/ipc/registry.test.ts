import type { IpcMainInvokeEvent } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type RawHandler = (event: IpcMainInvokeEvent, payload?: unknown) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, RawHandler>(),
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: RawHandler) => {
      mocks.handlers.set(channel, fn)
    })
  }
}))

vi.mock('../logger', () => ({ createLogger: () => mocks.log }))

vi.mock('../windows/common', () => ({
  trustedOrigins: () => ['http://localhost:5173', 'file:///app/out/renderer']
}))

function eventFrom(url: string | null): IpcMainInvokeEvent {
  return { senderFrame: url === null ? null : { url } } as unknown as IpcMainInvokeEvent
}

const TRUSTED = eventFrom('http://localhost:5173/overlay.html')

function call(channel: string, event: IpcMainInvokeEvent, payload?: unknown): Promise<unknown> {
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`No handler registered for ${channel}`)
  return handler(event, payload)
}

// The registry keeps module-level state, so load a fresh copy for every test.
async function loadRegistry() {
  return import('./registry')
}

describe('registerHandler', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  it('registers the channel with ipcMain', async () => {
    const { registerHandler } = await loadRegistry()
    registerHandler('app:getVersion', () => ({ version: '1.2.3' }))

    expect(mocks.handlers.has('app:getVersion')).toBe(true)
  })

  it('runs the handler for a valid payload and returns its result', async () => {
    const { registerHandler } = await loadRegistry()
    const fn = vi.fn(() => ({ version: '1.2.3' }))
    registerHandler('app:getVersion', fn)

    await expect(call('app:getVersion', TRUSTED)).resolves.toEqual({ version: '1.2.3' })
    expect(fn).toHaveBeenCalledWith(undefined, TRUSTED)
  })

  it('awaits async handlers', async () => {
    const { registerHandler } = await loadRegistry()
    registerHandler('app:getVersion', async () => ({ version: '9.9.9' }))

    await expect(call('app:getVersion', TRUSTED)).resolves.toEqual({ version: '9.9.9' })
  })

  it('rejects a payload that fails the zod schema without running the handler', async () => {
    const { registerHandler, IpcValidationError } = await loadRegistry()
    const fn = vi.fn(() => ({ version: '1.2.3' }))
    registerHandler('app:getVersion', fn)

    await expect(call('app:getVersion', TRUSTED, { evil: true })).rejects.toBeInstanceOf(
      IpcValidationError
    )
    expect(fn).not.toHaveBeenCalled()
    expect(mocks.log.warn).toHaveBeenCalled()
  })

  it.each([
    ['an unknown origin', eventFrom('https://evil.example.com/')],
    ['a missing sender frame', eventFrom(null)]
  ])('rejects calls from %s', async (_label, event) => {
    const { registerHandler } = await loadRegistry()
    const fn = vi.fn(() => ({ version: '1.2.3' }))
    registerHandler('app:getVersion', fn)

    await expect(call('app:getVersion', event)).rejects.toThrow(/untrusted sender/)
    expect(fn).not.toHaveBeenCalled()
  })

  it('accepts calls from the packaged file:// renderer', async () => {
    const { registerHandler } = await loadRegistry()
    registerHandler('app:getVersion', () => ({ version: '1.2.3' }))

    await expect(
      call('app:getVersion', eventFrom('file:///app/out/renderer/settings.html'))
    ).resolves.toEqual({ version: '1.2.3' })
  })

  it('logs and rethrows errors thrown by the handler', async () => {
    const { registerHandler } = await loadRegistry()
    registerHandler('app:getVersion', () => {
      throw new Error('boom')
    })

    await expect(call('app:getVersion', TRUSTED)).rejects.toThrow('boom')
    expect(mocks.log.error).toHaveBeenCalledWith('app:getVersion handler failed', expect.any(Error))
  })

  it('refuses to register the same channel twice', async () => {
    const { registerHandler } = await loadRegistry()
    registerHandler('app:getVersion', () => ({ version: '1.2.3' }))

    expect(() => registerHandler('app:getVersion', () => ({ version: '1.2.3' }))).toThrow(
      /already registered/
    )
  })
})

describe('registerHandler options', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  it('skips the per-call debug log for quiet channels', async () => {
    const { registerHandler } = await loadRegistry()
    registerHandler('app:getVersion', () => ({ version: '1' }), { quiet: true })
    await call('app:getVersion', TRUSTED)
    expect(mocks.log.debug).not.toHaveBeenCalled()
  })
})

describe('registerHandler: streams and counters', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  it('validates stream:open names', async () => {
    const { registerHandler } = await loadRegistry()
    const fn = vi.fn()
    registerHandler('stream:open', fn)

    await expect(call('stream:open', TRUSTED, { name: 'secrets' })).rejects.toThrow(
      /Invalid payload/
    )
    await expect(call('stream:open', TRUSTED, { name: 'transcript' })).resolves.toBeUndefined()
    expect(fn).toHaveBeenCalledOnce()
  })

  it('counts every invoke for the message-rate metrics', async () => {
    const { registerHandler } = await loadRegistry()
    const { ipcStats } = await import('./stats')
    registerHandler('app:getVersion', () => ({ version: '1' }))
    const before = ipcStats.invokes
    await call('app:getVersion', TRUSTED)
    await call('app:getVersion', TRUSTED)
    expect(ipcStats.invokes - before).toBe(2)
  })
})
