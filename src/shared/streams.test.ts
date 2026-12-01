import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStreamEndpoint, isStreamName, type PortAdapter } from './streams'
import type { TranscriptUpdate } from './transcript'

/** Node's global MessageChannel port (same structured-clone semantics as Electron's). */
type Port = InstanceType<typeof MessageChannel>['port1']

/** A port pair on the global MessageChannel. */
function pair() {
  const channel = new MessageChannel()
  const adapter = (port: Port): PortAdapter => ({
    post: (data) => port.postMessage(data),
    listen: (cb) => {
      port.addEventListener('message', (m) => cb((m as unknown as { data: unknown }).data))
    },
    start: () => port.start(),
    close: () => port.close()
  })
  return { a: channel.port1, b: channel.port2, adapter }
}

const tick = () => new Promise((r) => setTimeout(r, 10))
const reset = (sessionId: string): TranscriptUpdate => ({ type: 'reset', sessionId })

const opened: { close(): void }[] = []
afterEach(() => {
  for (const s of opened.splice(0)) s.close()
})

function endpoints(options: Parameters<typeof createStreamEndpoint<'transcript', Port>>[3] = {}) {
  const { a, b, adapter } = pair()
  const sender = createStreamEndpoint('transcript', a, adapter(a))
  const receiver = createStreamEndpoint('transcript', b, adapter(b), options)
  opened.push(sender, receiver)
  return { sender, receiver }
}

describe('createStreamEndpoint', () => {
  it('delivers posted messages to subscribers, in order', async () => {
    const { sender, receiver } = endpoints()
    const got: TranscriptUpdate[] = []
    receiver.onMessage((u) => got.push(u))
    sender.post(reset('1'))
    sender.post(reset('2'))
    await tick()
    expect(got).toEqual([reset('1'), reset('2')])
  })

  it('queues messages until the first subscriber', async () => {
    const { sender, receiver } = endpoints()
    sender.post(reset('early'))
    await tick()
    const got: TranscriptUpdate[] = []
    receiver.onMessage((u) => got.push(u))
    await tick()
    expect(got).toEqual([reset('early')])
  })

  it('copies typed arrays (audio frames) intact', async () => {
    const { a, b, adapter } = pair()
    const sender = createStreamEndpoint('audio:them', a, adapter(a))
    const receiver = createStreamEndpoint('audio:them', b, adapter(b))
    opened.push(sender, receiver)
    const pcm = Int16Array.from({ length: 1600 }, (_, i) => i - 800)
    const got = new Promise((r) => receiver.onMessage((c) => r(c.pcm)))
    sender.post({
      source: 'system',
      seq: 0,
      sampleRate: 16000,
      pcm,
      rms: 0.1,
      peak: 0.2,
      timestamp: 1
    })
    expect(await got).toEqual(pcm)
  })

  it('fans out to several subscribers and stops after unsubscribe', async () => {
    const { sender, receiver } = endpoints()
    const one = vi.fn()
    const two = vi.fn()
    receiver.onMessage(one)
    const offTwo = receiver.onMessage(two)
    sender.post(reset('a'))
    await tick()
    offTwo()
    sender.post(reset('b'))
    await tick()
    expect(one).toHaveBeenCalledTimes(2)
    expect(two).toHaveBeenCalledTimes(1)
  })

  it('drops messages that fail validation', async () => {
    const onInvalid = vi.fn()
    const { sender, receiver } = endpoints({
      validate: (d) => ((d as TranscriptUpdate).type === 'reset' ? (d as TranscriptUpdate) : null),
      onInvalid
    })
    const got = vi.fn()
    receiver.onMessage(got)
    sender.post({ type: 'remove', id: 'x' })
    sender.post(reset('ok'))
    await tick()
    expect(got).toHaveBeenCalledExactlyOnceWith(reset('ok'))
    expect(onInvalid).toHaveBeenCalledExactlyOnceWith({ type: 'remove', id: 'x' })
  })

  it('keeps delivering when one listener throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { sender, receiver } = endpoints()
    const ok = vi.fn()
    receiver.onMessage(() => {
      throw new Error('boom')
    })
    receiver.onMessage(ok)
    sender.post(reset('1'))
    await tick()
    expect(ok).toHaveBeenCalledOnce()
    error.mockRestore()
  })

  it('counts traffic and ignores posts after close', async () => {
    const traffic = vi.fn()
    const { a, b, adapter } = pair()
    const sender = createStreamEndpoint('transcript', a, adapter(a), { onTraffic: traffic })
    const receiver = createStreamEndpoint('transcript', b, adapter(b))
    opened.push(receiver)
    const got = vi.fn()
    receiver.onMessage(got)
    sender.post(reset('1'))
    sender.close()
    expect(sender.closed).toBe(true)
    sender.post(reset('2'))
    await tick()
    expect(traffic).toHaveBeenCalledExactlyOnceWith('out')
    expect(got).toHaveBeenCalledTimes(1)
  })
})

describe('isStreamName', () => {
  it('accepts only declared streams', () => {
    expect(isStreamName('audio:them')).toBe(true)
    expect(isStreamName('assist')).toBe(true)
    expect(isStreamName('secrets')).toBe(false)
    expect(isStreamName(1)).toBe(false)
  })
})
