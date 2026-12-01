import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'

// Electron's MessagePortMain on top of Node's MessagePort (it wraps data in an event).
class FakePortMain {
  constructor(readonly port: MessagePort) {}
  postMessage(data: unknown) {
    this.port.postMessage(data)
  }
  on(event: string, cb: (e?: { data: unknown }) => void) {
    if (event === 'message') this.port.on('message', (data) => cb({ data }))
    if (event === 'close') this.port.on('close', () => cb())
    return this
  }
  start() {
    this.port.start()
  }
  close() {
    this.port.close()
  }
}

vi.mock('electron', () => ({
  MessageChannelMain: class {
    port1: FakePortMain
    port2: MessagePort
    constructor() {
      const c = new MessageChannel()
      this.port1 = new FakePortMain(c.port1)
      this.port2 = c.port2
    }
  }
}))
vi.mock('../logger', () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }))

/** A window: records the port main sends it and can be destroyed. */
function fakeWindow(id: number) {
  const destroyed: (() => void)[] = []
  const received: { channel: string; name: string; port: MessagePort }[] = []
  const wc = {
    id,
    postMessage: (channel: string, info: { name: string }, ports: MessagePort[]) =>
      received.push({ channel, name: info.name, port: ports[0]! }),
    once: (event: string, cb: () => void) => event === 'destroyed' && destroyed.push(cb)
  }
  return {
    wc: wc as unknown as WebContents,
    received,
    destroy: () => destroyed.forEach((cb) => cb())
  }
}

const tick = () => new Promise((r) => setTimeout(r, 20))

async function load() {
  vi.resetModules()
  const streams = await import('./streams')
  const { ipcStats } = await import('./stats')
  return { ...streams, ipcStats }
}

describe('main streams', () => {
  beforeEach(() => vi.clearAllMocks())

  it('opens a channel and hands the renderer its port', async () => {
    const { openStream, openStreamCount } = await load()
    const win = fakeWindow(1)
    openStream('transcript', win.wc)
    expect(win.received).toEqual([
      expect.objectContaining({ channel: 'stream:port', name: 'transcript' })
    ])
    expect(openStreamCount('transcript')).toBe(1)
    win.received[0]!.port.close()
  })

  it('broadcasts to every window that opened the stream', async () => {
    const { openStream, broadcast, ipcStats } = await load()
    const a = fakeWindow(1)
    const b = fakeWindow(2)
    openStream('assist', a.wc)
    openStream('assist', b.wc)
    const got: unknown[] = []
    for (const w of [a, b]) w.received[0]!.port.on('message', (d) => got.push(d))
    broadcast('assist', { type: 'reset' })
    await tick()
    expect(got).toEqual([{ type: 'reset' }, { type: 'reset' }])
    expect(ipcStats.streamOut).toBe(2)
    for (const w of [a, b]) w.received[0]!.port.close()
  })

  it('passes renderer messages to onStream after validation', async () => {
    const { openStream, onStream, setStreamValidator, ipcStats } = await load()
    setStreamValidator('audio:them', (d) =>
      (d as { seq?: unknown }).seq === 1 ? (d as never) : null
    )
    const got = vi.fn()
    const off = onStream('audio:them', got)
    const win = fakeWindow(3)
    openStream('audio:them', win.wc)
    const port = win.received[0]!.port
    port.postMessage({ seq: 'bad' })
    port.postMessage({ seq: 1 })
    await tick()
    expect(got).toHaveBeenCalledExactlyOnceWith({ seq: 1 })
    expect(ipcStats.streamIn).toBe(1)
    off()
    port.postMessage({ seq: 1 })
    await tick()
    expect(got).toHaveBeenCalledTimes(1)
    port.close()
  })

  it("replaces a window's stream when it reopens (page reload)", async () => {
    const { openStream, broadcast, openStreamCount } = await load()
    const win = fakeWindow(4)
    openStream('transcript', win.wc)
    openStream('transcript', win.wc)
    expect(openStreamCount('transcript')).toBe(1)
    const [oldPort, newPort] = win.received.map((r) => r.port)
    const oldGot = vi.fn()
    const newGot = vi.fn()
    oldPort!.on('message', oldGot)
    newPort!.on('message', newGot)
    broadcast('transcript', { type: 'reset', sessionId: 's' })
    await tick()
    expect(oldGot).not.toHaveBeenCalled()
    expect(newGot).toHaveBeenCalledOnce()
    newPort!.close()
  })

  it("closes a window's streams when the window is destroyed", async () => {
    const { openStream, openStreamCount } = await load()
    const win = fakeWindow(5)
    openStream('transcript', win.wc)
    openStream('assist', win.wc)
    win.destroy()
    expect(openStreamCount('transcript')).toBe(0)
    expect(openStreamCount('assist')).toBe(0)
  })
})
