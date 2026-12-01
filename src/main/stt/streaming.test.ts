import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssemblyAiAdapter } from './providers/assemblyai'
import { DeepgramAdapter } from './providers/deepgram'
import { SpeechmaticsAdapter } from './providers/speechmatics'
import {
  CLOSE_TIMEOUT_MS,
  FatalCredentialsError,
  MAX_BUFFER_SECONDS,
  READY_TIMEOUT_MS,
  StreamingSttProvider,
  type SocketLike,
  type SttAdapter,
  type SttCredentials
} from './streaming'
import type { SttEvents } from './types'

/** Timing-sensitive engine behaviour, with a fake socket and fake timers. */

class FakeSocket extends EventEmitter implements SocketLike {
  readyState = 0
  sent: (string | Buffer)[] = []
  pings = 0
  send(data: string | Buffer): void {
    this.sent.push(data)
  }
  ping(): void {
    this.pings++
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
  server(data: object): void {
    this.emit('message', Buffer.from(JSON.stringify(data)), false)
  }
  drop(code = 1011): void {
    this.readyState = 3
    this.emit('close', code, Buffer.from('drop'))
  }
  audio(): Buffer[] {
    return this.sent.filter((d): d is Buffer => Buffer.isBuffer(d))
  }
  texts(): string[] {
    return this.sent.filter((d): d is string => typeof d === 'string')
  }
}

const OPTS = { language: 'en', keywords: [], source: 'system' as const }
const chunk = (v = 1) => new Int16Array(1600).fill(v)

describe('StreamingSttProvider engine', () => {
  let sockets: FakeSocket[]
  const current = () => sockets.at(-1)!

  function make(adapter: SttAdapter) {
    const provider = new StreamingSttProvider(adapter, 'key', {
      createSocket: () => {
        const s = new FakeSocket()
        sockets.push(s)
        return s
      },
      random: () => 0.5
    })
    const events: { [K in keyof SttEvents]: SttEvents[K][] } = {
      partial: [],
      final: [],
      startOfTurn: [],
      eagerEndOfTurn: [],
      turnResumed: [],
      endOfTurn: [],
      error: [],
      status: []
    }
    for (const name of Object.keys(events) as (keyof SttEvents)[]) {
      provider.on(name, (p) => (events[name] as unknown[]).push(p))
    }
    return { provider, events }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    sockets = []
  })
  afterEach(() => vi.useRealTimers())

  it('sends 100 ms of silence once ready when the adapter asks for it (Deepgram)', () => {
    const { provider } = make(new DeepgramAdapter())
    void provider.start(OPTS)
    current().open()
    expect(current().audio()).toHaveLength(1)
    expect(current().audio()[0]!.length).toBe(3200)
  })

  it('joins 40 ms frames into frames of at least 50 ms for AssemblyAI, padding on flush', () => {
    const { provider } = make(new AssemblyAiAdapter())
    void provider.start(OPTS)
    current().open()
    current().server({ type: 'Begin', id: 'x', expires_at: 0 })
    const frame = (v: number) => new Int16Array(640).fill(v) // 40 ms
    provider.pushAudio(frame(1))
    expect(current().audio()).toHaveLength(0) // 40 ms is too short on its own
    provider.pushAudio(frame(2))
    expect(
      current()
        .audio()
        .map((b) => b.length)
    ).toEqual([2560]) // 80 ms
    provider.pushAudio(frame(3))
    provider.flush() // speech ended: the remainder is padded to 50 ms
    const sent = current().audio()
    expect(sent.map((b) => b.length)).toEqual([2560, 1600])
    expect(sent[1]!.readInt16LE(0)).toBe(3)
    expect(sent[1]!.readInt16LE(1598)).toBe(0)
  })

  it('sends 40 ms frames as they are to services without a minimum (Deepgram)', () => {
    const { provider } = make(new DeepgramAdapter())
    void provider.start(OPTS)
    current().open()
    provider.pushAudio(new Int16Array(640).fill(7))
    expect(
      current()
        .audio()
        .map((b) => b.length)
    ).toEqual([3200, 1280])
  })

  it('holds audio until the provider says it is ready (Speechmatics RecognitionStarted)', () => {
    const { provider } = make(new SpeechmaticsAdapter())
    void provider.start(OPTS)
    current().open()
    provider.pushAudio(chunk(5))
    expect(current().audio()).toHaveLength(0) // StartRecognition sent, audio held
    expect(JSON.parse(current().texts()[0]!)).toMatchObject({ message: 'StartRecognition' })
    current().server({ message: 'RecognitionStarted' })
    expect(
      current()
        .audio()
        .map((b) => b.readInt16LE(0))
    ).toEqual([5])
  })

  it('sends text keep-alives (Deepgram) only during silence', async () => {
    const { provider } = make(new DeepgramAdapter())
    void provider.start(OPTS)
    current().open()
    for (let i = 0; i < 30; i++) {
      provider.pushAudio(chunk())
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(current().texts()).toEqual([])
    await vi.advanceTimersByTimeAsync(12_000)
    expect(
      current()
        .texts()
        .filter((t) => t === '{"type":"KeepAlive"}').length
    ).toBeGreaterThanOrEqual(2)
  })

  it('sends WebSocket pings as keep-alive (Speechmatics)', async () => {
    const { provider } = make(new SpeechmaticsAdapter())
    void provider.start(OPTS)
    current().open()
    current().server({ message: 'RecognitionStarted' })
    await vi.advanceTimersByTimeAsync(65_000)
    expect(current().pings).toBeGreaterThanOrEqual(2)
  })

  it('backs off exponentially while reconnecting', async () => {
    const { provider, events } = make(new DeepgramAdapter())
    void provider.start(OPTS)
    current().drop()
    const delays: number[] = []
    for (let i = 0; i < 4; i++) {
      const s = events.status.at(-1)
      if (s?.state === 'reconnecting') delays.push(s.retryInMs)
      await vi.advanceTimersByTimeAsync(40_000)
      current().drop()
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000])
  })

  it('keeps only the newest 30 s while offline', async () => {
    const { provider } = make(new DeepgramAdapter())
    void provider.start(OPTS)
    current().drop()
    for (let i = 0; i < MAX_BUFFER_SECONDS * 10 + 50; i++) provider.pushAudio(chunk(i))
    await vi.advanceTimersByTimeAsync(1000)
    current().open()
    const frames = current().audio()
    expect(frames).toHaveLength(MAX_BUFFER_SECONDS * 10)
    expect(frames[0]!.readInt16LE(0)).toBe(50)
  })

  it('maps result times to wall clock', () => {
    const { provider, events } = make(new DeepgramAdapter())
    void provider.start(OPTS)
    current().open() // silence occupies stream 0-0.1 s
    provider.pushAudio(chunk(), 50_000) // stream 0.1-0.2 s was captured at 50,000
    current().server({
      type: 'Results',
      start: 0.1,
      duration: 0.1,
      is_final: true,
      speech_final: true,
      channel: { alternatives: [{ transcript: 'Hi.' }] }
    })
    expect(events.final[0]).toMatchObject({ text: 'Hi.', start: 50_000, end: 50_100 })
  })

  it('terminates a socket that never answers the close request, then reports closed', async () => {
    const { provider, events } = make(new DeepgramAdapter())
    void provider.start(OPTS)
    current().open()
    const stopped = provider.stop()
    expect(current().texts()).toContain('{"type":"CloseStream"}')
    await vi.advanceTimersByTimeAsync(CLOSE_TIMEOUT_MS)
    await stopped
    expect(events.status.at(-1)).toEqual({ state: 'closed' })
  })
})

describe('StreamingSttProvider readiness timeout', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('drops and reconnects a socket whose session never starts (and start() resolves)', async () => {
    const sockets: FakeSocket[] = []
    const provider = new StreamingSttProvider(new SpeechmaticsAdapter(), 'key', {
      createSocket: () => {
        const s = new FakeSocket()
        sockets.push(s)
        return s
      },
      random: () => 0.5
    })
    const statuses: string[] = []
    provider.on('status', (s) => statuses.push(s.state))
    let resolved = false
    void provider.start(OPTS).then(() => (resolved = true))
    sockets[0]!.open() // StartRecognition sent, but no RecognitionStarted ever comes
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS)
    expect(statuses).toContain('reconnecting')
    expect(resolved).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(sockets).toHaveLength(2)
  })
})

describe('per-connection credentials (CallPilot cloud)', () => {
  const opened: { url: string; headers: Record<string, string> }[] = []
  const fake = () => ({
    createSocket: (url: string, headers: Record<string, string>) => {
      opened.push({ url, headers })
      return new FakeSocket()
    },
    random: () => 0.5
  })
  const start = async (credentials: () => Promise<SttCredentials>) => {
    opened.length = 0
    const provider = new StreamingSttProvider(new DeepgramAdapter(), 'unused', {
      ...fake(),
      credentials
    })
    const errors: SttEvents['error'][] = []
    provider.on('error', (e) => errors.push(e))
    void provider.start({ language: 'en', keywords: [], source: 'system' })
    await new Promise((r) => setTimeout(r, 0))
    return { provider, errors }
  }

  it('a short-lived token goes in a Bearer header', async () => {
    await start(async () => ({ apiKey: 'dg-temp', auth: 'bearer' }))
    expect(opened[0]!.headers).toEqual({ Authorization: 'Bearer dg-temp' })
  })

  it('a query token goes in the URL, with no auth header', async () => {
    await start(async () => ({ apiKey: 'aai-temp', auth: 'query' }))
    expect(new URL(opened[0]!.url).searchParams.get('token')).toBe('aai-temp')
    expect(opened[0]!.headers).toEqual({})
  })

  it('the proxy gets the CallPilot token in the provider’s usual header', async () => {
    await start(async () => ({
      apiKey: 'callpilot-access',
      baseUrl: 'wss://cloud.example/stt/proxy/deepgram'
    }))
    expect(opened[0]!.url.startsWith('wss://cloud.example/stt/proxy/deepgram?')).toBe(true)
    expect(opened[0]!.headers).toEqual({ Authorization: 'Token callpilot-access' })
  })

  it('out of credits is fatal: no connection and no retries', async () => {
    const { errors } = await start(async () => {
      throw new FatalCredentialsError('Out of credits')
    })
    expect(opened).toEqual([])
    expect(errors).toEqual([{ message: 'Out of credits', fatal: true }])
  })
})
