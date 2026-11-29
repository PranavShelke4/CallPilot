import { EventEmitter } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws'
import type { SttEvents } from '../types'
import { KEEP_ALIVE_MS, MAX_BUFFER_SECONDS, DeepgramProvider, type SocketLike } from './provider'

// --- A fake socket for timing-sensitive unit tests --------------------------------

class FakeSocket extends EventEmitter implements SocketLike {
  readyState = 0
  sent: (string | Buffer)[] = []
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>
  ) {
    super()
  }
  send(data: string | Buffer): void {
    this.sent.push(data)
  }
  close(code = 1000): void {
    this.readyState = 3
    this.emit('close', code, Buffer.from(''))
  }
  terminate(): void {
    this.close(1006)
  }
  open(): void {
    this.readyState = 1
    this.emit('open')
  }
  serverMessage(data: object): void {
    this.emit('message', Buffer.from(JSON.stringify(data)), false)
  }
  drop(code = 1011, reason = 'NET-0001'): void {
    this.readyState = 3
    this.emit('close', code, Buffer.from(reason))
  }
  audioFrames(): Buffer[] {
    return this.sent.filter((d): d is Buffer => Buffer.isBuffer(d))
  }
  textFrames(): string[] {
    return this.sent.filter((d): d is string => typeof d === 'string')
  }
}

function collect(provider: DeepgramProvider) {
  const events: { [K in keyof SttEvents]: SttEvents[K][] } = {
    partial: [],
    final: [],
    error: [],
    status: []
  }
  for (const name of Object.keys(events) as (keyof SttEvents)[]) {
    provider.on(name, (payload) => (events[name] as unknown[]).push(payload))
  }
  return events
}

const chunk = (value = 1000) => new Int16Array(1600).fill(value)
const OPTS = { language: 'en', keywords: ['CallPilot'], source: 'system' as const }

describe('DeepgramProvider (unit)', () => {
  let sockets: FakeSocket[]
  let provider: DeepgramProvider
  let events: ReturnType<typeof collect>
  const current = () => sockets.at(-1)!

  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
    provider = new DeepgramProvider('secret-key', {
      createSocket: (url, headers) => {
        const s = new FakeSocket(url, headers)
        sockets.push(s)
        return s
      },
      random: () => 0.5
    })
    events = collect(provider)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('connects with the token header and the documented query', async () => {
    const started = provider.start(OPTS)
    expect(current().headers).toEqual({ Authorization: 'Token secret-key' })
    expect(current().url).toContain('model=nova-3')
    expect(current().url).toContain('keyterm=CallPilot')
    current().open()
    await started
    expect(events.status.map((s) => s.state)).toEqual(['connecting', 'open'])
  })

  it('sends 100 ms of silence on open, then audio as binary frames', async () => {
    void provider.start(OPTS)
    current().open()
    expect(current().audioFrames()).toHaveLength(1)
    expect(current().audioFrames()[0]!.length).toBe(3200) // 1600 samples * 2 bytes
    provider.pushAudio(chunk(7))
    expect(current().audioFrames()).toHaveLength(2)
    expect(current().audioFrames()[1]!.readInt16LE(0)).toBe(7)
  })

  it('sends KeepAlive during silence, but not while audio flows', async () => {
    void provider.start(OPTS)
    current().open()
    for (let i = 0; i < 30; i++) {
      provider.pushAudio(chunk())
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(current().textFrames()).toEqual([])
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 3)
    expect(
      current()
        .textFrames()
        .filter((t) => t === '{"type":"KeepAlive"}').length
    ).toBeGreaterThanOrEqual(2)
  })

  it('reconnects with exponential backoff and replays audio buffered meanwhile', async () => {
    void provider.start(OPTS)
    current().open()
    current().drop(1011, 'NET-0001')
    expect(events.error.at(-1)).toMatchObject({
      fatal: false,
      message: expect.stringMatching(/1011/)
    })
    expect(events.status.at(-1)).toEqual({ state: 'reconnecting', attempt: 1, retryInMs: 1000 })

    provider.pushAudio(chunk(11)) // while offline: buffered
    provider.pushAudio(chunk(12))
    await vi.advanceTimersByTimeAsync(1000)
    expect(sockets).toHaveLength(2)
    current().drop() // fails again before opening
    expect(events.status.at(-1)).toMatchObject({ attempt: 2, retryInMs: 2000 })
    await vi.advanceTimersByTimeAsync(2000)
    current().open()

    const frames = current().audioFrames()
    expect(frames.map((f) => f.readInt16LE(0))).toEqual([11, 12]) // buffer replayed, no silence needed
  })

  it('caps the offline buffer at 30 s, keeping the newest audio', async () => {
    void provider.start(OPTS)
    current().drop()
    for (let i = 0; i < MAX_BUFFER_SECONDS * 10 + 50; i++) provider.pushAudio(chunk(i % 30000))
    await vi.advanceTimersByTimeAsync(1000)
    current().open()
    const frames = current().audioFrames()
    expect(frames).toHaveLength(MAX_BUFFER_SECONDS * 10)
    expect(frames[0]!.readInt16LE(0)).toBe(50) // the oldest 5 s were dropped
  })

  it('treats HTTP 401 as fatal: no retry, audio ignored', async () => {
    const started = provider.start(OPTS)
    current().emit('unexpected-response', {}, { statusCode: 401 })
    await started
    expect(events.error.at(-1)).toMatchObject({
      fatal: true,
      message: expect.stringMatching(/rejected the API key/)
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sockets).toHaveLength(1)
    provider.pushAudio(chunk())
    expect(events.status.at(-1)).toEqual({ state: 'closed' })
  })

  it('retries other HTTP errors (e.g. 503)', async () => {
    void provider.start(OPTS)
    current().emit('unexpected-response', {}, { statusCode: 503 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(sockets).toHaveLength(2)
  })

  it('maps results to wall-clock time and emits partial/final', async () => {
    void provider.start(OPTS)
    current().open() // sends 0.1 s silence "now"
    const t0 = Date.now()
    provider.pushAudio(chunk(), 50_000) // stream 0.1-0.2 s was captured at wall 50,000
    current().serverMessage({
      type: 'Results',
      start: 0.1,
      duration: 0.1,
      is_final: false,
      speech_final: false,
      channel: { alternatives: [{ transcript: 'hel', confidence: 0.5 }] }
    })
    current().serverMessage({
      type: 'Results',
      start: 0.1,
      duration: 0.1,
      is_final: true,
      speech_final: true,
      channel: { alternatives: [{ transcript: 'Hello.', confidence: 0.9 }] }
    })
    expect(events.partial).toEqual([{ text: 'hel', start: 50_000, end: 50_100, confidence: 0.5 }])
    expect(events.final).toEqual([
      { text: 'Hello.', start: 50_000, end: 50_100, confidence: 0.9, endOfUtterance: true }
    ])
    expect(t0).toBeGreaterThan(0)
  })

  it('turns UtteranceEnd into an end-of-utterance final and ignores empty interims', async () => {
    void provider.start(OPTS)
    current().open()
    current().serverMessage({
      type: 'Results',
      start: 0,
      duration: 0.1,
      is_final: false,
      channel: { alternatives: [{ transcript: '' }] }
    })
    current().serverMessage({ type: 'UtteranceEnd', last_word_end: 0.05 })
    expect(events.partial).toEqual([])
    expect(events.final).toEqual([expect.objectContaining({ text: '', endOfUtterance: true })])
  })

  it('flush sends Finalize; stop sends CloseStream and waits for the close', async () => {
    void provider.start(OPTS)
    current().open()
    provider.flush()
    expect(current().textFrames()).toContain('{"type":"Finalize"}')

    const stopped = provider.stop()
    expect(current().textFrames()).toContain('{"type":"CloseStream"}')
    current().close(1000)
    await stopped
    expect(events.status.at(-1)).toEqual({ state: 'closed' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sockets).toHaveLength(1) // no reconnect after a deliberate stop
  })

  it('stop terminates a socket that never answers CloseStream', async () => {
    void provider.start(OPTS)
    current().open()
    const socket = current()
    const terminate = vi.spyOn(socket, 'terminate')
    const stopped = provider.stop()
    await vi.advanceTimersByTimeAsync(3000)
    await stopped
    expect(terminate).toHaveBeenCalled()
  })
})

// --- Integration: real WebSocket server on localhost --------------------------------

describe('DeepgramProvider (real WebSocket)', () => {
  let server: Server
  let wss: WebSocketServer
  let baseUrl: string
  let connections: {
    socket: ServerSocket
    url: string
    auth: string | undefined
    audio: Buffer[]
    text: string[]
  }[]
  let rejectWith: number | null

  beforeEach(async () => {
    connections = []
    rejectWith = null
    server = createServer()
    wss = new WebSocketServer({
      server,
      verifyClient: (_info, done) => (rejectWith ? done(false, rejectWith) : done(true))
    })
    wss.on('connection', (socket, req) => {
      const conn = {
        socket,
        url: req.url ?? '',
        auth: req.headers.authorization,
        audio: [] as Buffer[],
        text: [] as string[]
      }
      connections.push(conn)
      socket.on('message', (data, isBinary) => {
        if (isBinary) conn.audio.push(data as Buffer)
        else conn.text.push(data.toString())
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/v1/listen`
  })

  afterEach(async () => {
    for (const client of wss.clients) client.terminate()
    await new Promise((resolve) => wss.close(resolve))
    await new Promise((resolve) => server.close(resolve))
  })

  const until = async (check: () => boolean, ms = 3000) => {
    const end = Date.now() + ms
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  it('streams audio, receives results, survives a server drop, and stops cleanly', async () => {
    const provider = new DeepgramProvider('real-key', { baseUrl, random: () => 0 })
    const events = collect(provider)
    await provider.start({ language: 'multi', keywords: ['Acme Corp'], source: 'mic' })

    await until(() => connections.length === 1)
    const first = connections[0]!
    expect(first.auth).toBe('Token real-key')
    const query = new URL(first.url, 'ws://x').searchParams
    expect(query.get('language')).toBe('multi')
    expect(query.getAll('keyterm')).toEqual(['Acme Corp'])

    provider.pushAudio(chunk(42))
    await until(() => first.audio.length === 2) // silence + our chunk
    expect(first.audio[1]!.readInt16LE(0)).toBe(42)

    first.socket.send(
      JSON.stringify({
        type: 'Results',
        start: 0,
        duration: 0.2,
        is_final: true,
        speech_final: false,
        channel: { alternatives: [{ transcript: 'Testing one two.', confidence: 0.99 }] }
      })
    )
    await until(() => events.final.length === 1)
    expect(events.final[0]!.text).toBe('Testing one two.')

    // Server drops us; audio sent meanwhile must arrive on the new connection.
    first.socket.close(1011, 'NET-0001')
    await until(() => events.status.some((s) => s.state === 'reconnecting'))
    provider.pushAudio(chunk(99))
    await until(() => connections.length === 2 && connections[1]!.audio.length >= 1, 5000)
    expect(connections[1]!.audio[0]!.readInt16LE(0)).toBe(99)

    const stopped = provider.stop()
    await until(() => connections[1]!.text.includes('{"type":"CloseStream"}'))
    connections[1]!.socket.close(1000)
    await stopped
    expect(events.status.at(-1)).toEqual({ state: 'closed' })
  }, 15_000)

  it('reports an invalid key (HTTP 401) as fatal without retrying', async () => {
    rejectWith = 401
    const provider = new DeepgramProvider('bad-key', { baseUrl })
    const events = collect(provider)
    await provider.start(OPTS)
    expect(events.error.at(-1)).toMatchObject({ fatal: true })
    await new Promise((r) => setTimeout(r, 1500))
    expect(events.status.filter((s) => s.state === 'connecting')).toHaveLength(1)
  })
})
