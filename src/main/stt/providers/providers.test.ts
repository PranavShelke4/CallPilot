/**
 * Each speech-to-text provider against a mocked WebSocket server (ws) that speaks its
 * protocol: connect (auth + handshake), partial, final, reconnect after a drop, and a
 * fatal error. The same scenarios run for every provider.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws'
import type { SttProviderId } from '@shared/stt'
import type { SttEvents, SttProvider } from '../types'
import { createSttProvider } from '.'

// --- Mock server ---------------------------------------------------------------------

interface Conn {
  ws: ServerSocket
  url: URL
  headers: IncomingHttpHeaders
  texts: string[]
  binary: Buffer[]
  json: () => Record<string, unknown>[]
}

class MockServer {
  private server!: Server
  private wss!: WebSocketServer
  conns: Conn[] = []
  rejectWith: number | null = null
  onMessage: (conn: Conn, text: string) => void = () => {}
  onConnect: (conn: Conn) => void = () => {}

  async start(): Promise<void> {
    this.server = createServer()
    this.wss = new WebSocketServer({
      server: this.server,
      verifyClient: (_info, done) => (this.rejectWith ? done(false, this.rejectWith) : done(true))
    })
    this.wss.on('connection', (ws, req) => {
      const conn: Conn = {
        ws,
        url: new URL(req.url ?? '/', 'ws://localhost'),
        headers: req.headers,
        texts: [],
        binary: [],
        json: () =>
          conn.texts.flatMap((t) => {
            try {
              return [JSON.parse(t) as Record<string, unknown>]
            } catch {
              return []
            }
          })
      }
      this.conns.push(conn)
      ws.on('message', (data, isBinary) => {
        if (isBinary) conn.binary.push(data as Buffer)
        else {
          const text = data.toString()
          conn.texts.push(text)
          this.onMessage(conn, text)
        }
      })
      this.onConnect(conn)
    })
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
  }

  url(path: string): string {
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}${path}`
  }

  async stop(): Promise<void> {
    for (const client of this.wss.clients) client.terminate()
    await new Promise((resolve) => this.wss.close(resolve))
    await new Promise((resolve) => this.server.close(resolve))
  }
}

const send = (conn: Conn, data: object) => conn.ws.send(JSON.stringify(data))

async function until(check: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 10))
  }
}

// --- Per-provider protocol fixtures ------------------------------------------------------

interface Fixture {
  id: SttProviderId
  path: string
  /** Asserts the handshake: auth header and query. */
  checkHandshake(conn: Conn): void
  /** Server side of connection setup (send Begin, answer StartRecognition, ...). */
  serve(server: MockServer): void
  /** Asserts what the client sent before/with audio. */
  checkSetup(conn: Conn): void
  /** Number of audio frames the server received on this connection. */
  audioFrames(conn: Conn): number
  /** Runs before results are sent (e.g. OpenAI needs a commit first). */
  beforeResults?(provider: SttProvider, conn: Conn): Promise<void>
  sendPartial(conn: Conn, text: string): void
  sendFinal(conn: Conn, text: string): void
  /** How the finals look: provider-specific shape of the last final event. */
  finalEndsUtterance: boolean
  dropConnection(conn: Conn): void
  /** When the fatal error happens: HTTP rejection on connect, or a close/error once connected. */
  fatalTiming: 'before-connect' | 'after-connect'
  triggerFatal(server: MockServer, conn?: Conn): void
  fatalMessage: RegExp
}

const KEY = 'test-key-123'
const OPTS = { language: 'en', keywords: ['Acme'], source: 'system' as const }

const deepgram: Fixture = {
  id: 'deepgram',
  path: '/v1/listen',
  checkHandshake(conn) {
    expect(conn.headers.authorization).toBe(`Token ${KEY}`)
    expect(conn.url.searchParams.get('model')).toBe('nova-3')
    expect(conn.url.searchParams.get('encoding')).toBe('linear16')
    expect(conn.url.searchParams.getAll('keyterm')).toEqual(['Acme'])
  },
  serve(server) {
    server.onMessage = (conn, text) => {
      if (text.includes('CloseStream')) conn.ws.close(1000)
    }
  },
  checkSetup() {},
  audioFrames: (conn) => conn.binary.length,
  sendPartial: (conn, text) =>
    send(conn, {
      type: 'Results',
      start: 0,
      duration: 0.5,
      is_final: false,
      channel: { alternatives: [{ transcript: text }] }
    }),
  sendFinal: (conn, text) =>
    send(conn, {
      type: 'Results',
      start: 0,
      duration: 0.5,
      is_final: true,
      speech_final: true,
      channel: { alternatives: [{ transcript: text, confidence: 0.9 }] }
    }),
  finalEndsUtterance: true,
  dropConnection: (conn) => conn.ws.close(1011, 'NET-0001'),
  fatalTiming: 'before-connect',
  triggerFatal: (server) => {
    server.rejectWith = 401
  },
  fatalMessage: /Deepgram rejected the API key \(HTTP 401\)/
}

const flux: Fixture = {
  id: 'deepgram-flux',
  path: '/v2/listen',
  checkHandshake(conn) {
    expect(conn.headers.authorization).toBe(`Token ${KEY}`)
    const q = conn.url.searchParams
    expect(q.get('model')).toBe('flux-general-en')
    expect(q.get('encoding')).toBe('linear16')
    expect(q.get('sample_rate')).toBe('16000')
    expect(q.get('eot_threshold')).toBe('0.78')
    expect(q.get('eager_eot_threshold')).toBe('0.55')
    expect(q.get('eot_timeout_ms')).toBe('5000')
    expect(q.getAll('keyterm')).toEqual(['Acme'])
    expect(q.get('language')).toBeNull() // Flux takes no language parameter
  },
  serve(server) {
    server.onConnect = (conn) => send(conn, { type: 'Connected', request_id: 'r1', sequence_id: 0 })
    server.onMessage = (conn, text) => {
      if (text.includes('CloseStream')) conn.ws.close(1000)
    }
  },
  checkSetup() {},
  audioFrames: (conn) => conn.binary.length,
  sendPartial: (conn, text) =>
    send(conn, {
      type: 'TurnInfo',
      request_id: 'r1',
      sequence_id: 1,
      event: 'Update',
      turn_index: 0,
      audio_window_start: 0,
      audio_window_end: 0.5,
      transcript: text,
      words: [{ word: text, confidence: 0.8, start: 0.1, end: 0.4 }],
      end_of_turn_confidence: 0.2
    }),
  sendFinal: (conn, text) =>
    send(conn, {
      type: 'TurnInfo',
      request_id: 'r1',
      sequence_id: 2,
      event: 'EndOfTurn',
      turn_index: 0,
      audio_window_start: 0,
      audio_window_end: 0.9,
      transcript: text,
      words: [{ word: text, confidence: 0.9, start: 0.1, end: 0.6 }],
      end_of_turn_confidence: 0.91,
      trigger: 'model'
    }),
  finalEndsUtterance: true,
  dropConnection: (conn) => conn.ws.close(1011, 'NET-0001'),
  fatalTiming: 'before-connect',
  triggerFatal: (server) => {
    server.rejectWith = 401
  },
  fatalMessage: /Deepgram rejected the API key \(HTTP 401\)/
}

const assemblyai: Fixture = {
  id: 'assemblyai',
  path: '/v3/ws',
  checkHandshake(conn) {
    expect(conn.headers.authorization).toBe(KEY) // no "Bearer"
    expect(conn.url.searchParams.get('speech_model')).toBe('assemblyai-stt-3-7-realtime')
    expect(conn.url.searchParams.get('sample_rate')).toBe('16000')
    expect(conn.url.searchParams.get('encoding')).toBe('pcm_s16le')
  },
  serve(server) {
    server.onConnect = (conn) =>
      send(conn, {
        type: 'Begin',
        id: 'session-1',
        expires_at: 0,
        configuration: { model: 'assemblyai-stt-3-7-realtime' }
      })
    server.onMessage = (conn, text) => {
      if (text.includes('"Terminate"'))
        send(conn, { type: 'Termination', audio_duration_seconds: 1 })
    }
  },
  checkSetup(conn) {
    expect(conn.json()[0]).toEqual({
      type: 'UpdateConfiguration',
      keyterms_prompt: ['Acme'],
      language_codes: ['en']
    })
  },
  audioFrames: (conn) => conn.binary.length,
  sendPartial: (conn, text) =>
    send(conn, {
      type: 'Turn',
      turn_order: 0,
      end_of_turn: false,
      turn_is_formatted: false,
      transcript: text,
      words: [{ text, start: 0, end: 400, confidence: 0.8, word_is_final: false }]
    }),
  sendFinal: (conn, text) =>
    send(conn, {
      type: 'Turn',
      turn_order: 0,
      end_of_turn: true,
      turn_is_formatted: true,
      transcript: text,
      utterance: text,
      words: [{ text, start: 0, end: 500, confidence: 0.9, word_is_final: true }]
    }),
  finalEndsUtterance: true,
  dropConnection: (conn) => conn.ws.close(3005, 'Session Cancelled: An error occurred'),
  fatalTiming: 'after-connect',
  triggerFatal: (_server, conn) => {
    conn!.ws.close(1008, 'Unauthorized Connection: Invalid API key')
  },
  fatalMessage: /AssemblyAI: Unauthorized Connection: Invalid API key/
}

const speechmatics: Fixture = {
  id: 'speechmatics',
  path: '/v2',
  checkHandshake(conn) {
    expect(conn.headers.authorization).toBe(`Bearer ${KEY}`)
  },
  serve(server) {
    server.onMessage = (conn, text) => {
      const msg = JSON.parse(text) as { message?: string }
      if (msg.message === 'StartRecognition') {
        // Audio must not arrive before RecognitionStarted.
        setTimeout(() => send(conn, { message: 'RecognitionStarted', id: 'rt-1' }), 50)
      }
      if (msg.message === 'EndOfStream') send(conn, { message: 'EndOfTranscript' })
    }
  },
  checkSetup(conn) {
    const start = conn.json()[0] as {
      message: string
      audio_format: object
      transcription_config: Record<string, unknown>
    }
    expect(start.message).toBe('StartRecognition')
    expect(start.audio_format).toEqual({ type: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 })
    expect(start.transcription_config).toMatchObject({
      language: 'en',
      model: 'enhanced',
      enable_partials: true,
      additional_vocab: ['Acme'],
      conversation_config: { end_of_utterance_silence_trigger: 0.5 }
    })
  },
  audioFrames: (conn) => conn.binary.length,
  sendPartial: (conn, text) =>
    send(conn, {
      message: 'AddPartialTranscript',
      metadata: { transcript: text, start_time: 0, end_time: 0.4 },
      results: []
    }),
  sendFinal: (conn, text) => {
    send(conn, {
      message: 'AddTranscript',
      metadata: { transcript: text, start_time: 0, end_time: 0.5 },
      results: []
    })
    send(conn, { message: 'EndOfUtterance', metadata: { start_time: 0.5, end_time: 0.5 } })
  },
  finalEndsUtterance: true, // the trailing EndOfUtterance
  dropConnection: (conn) => conn.ws.close(1011, 'internal_error'),
  fatalTiming: 'after-connect',
  triggerFatal: (_server, conn) => {
    send(conn!, { message: 'Error', type: 'not_authorised', reason: 'Invalid API key' })
    conn!.ws.close(4001, 'not_authorised')
  },
  fatalMessage: /Speechmatics: not_authorised/
}

const openai: Fixture = {
  id: 'openai',
  path: '/v1/realtime',
  checkHandshake(conn) {
    expect(conn.headers.authorization).toBe(`Bearer ${KEY}`)
    expect(conn.headers['openai-beta']).toBeUndefined() // GA interface
    expect(conn.url.searchParams.get('intent')).toBe('transcription')
  },
  serve(server) {
    let item = 0
    server.onMessage = (conn, text) => {
      const msg = JSON.parse(text) as { type?: string }
      if (msg.type === 'input_audio_buffer.commit') {
        send(conn, {
          type: 'input_audio_buffer.committed',
          item_id: `item_${++item}`,
          previous_item_id: null
        })
      }
    }
  },
  checkSetup(conn) {
    expect(conn.json()[0]).toEqual({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            transcription: { model: 'gpt-live-transcribe', languages: ['en'], keywords: ['Acme'] },
            turn_detection: null
          }
        }
      }
    })
  },
  audioFrames: (conn) =>
    conn.json().filter((m) => m['type'] === 'input_audio_buffer.append').length,
  async beforeResults(provider, conn) {
    provider.flush?.() // commit, so the server has an item to transcribe
    await until(() => conn.texts.some((t) => t.includes('input_audio_buffer.commit')))
    await new Promise((r) => setTimeout(r, 30))
  },
  sendPartial: (conn, text) =>
    send(conn, {
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'item_1',
      content_index: 0,
      delta: text
    }),
  sendFinal: (conn, text) =>
    send(conn, {
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'item_1',
      content_index: 0,
      transcript: text
    }),
  finalEndsUtterance: true,
  dropConnection: (conn) => conn.ws.close(1011, 'server_error'),
  fatalTiming: 'before-connect',
  triggerFatal: (server) => {
    server.rejectWith = 401
  },
  fatalMessage: /OpenAI rejected the API key \(HTTP 401\)/
}

// --- Scenarios, run for every provider -------------------------------------------------

function collect(provider: SttProvider) {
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
    provider.on(name, (payload) => (events[name] as unknown[]).push(payload))
  }
  return events
}

const chunk = (value = 500) => new Int16Array(1600).fill(value)

describe.each([deepgram, flux, assemblyai, speechmatics, openai])(
  '$id provider (mocked ws server)',
  (fx) => {
    let server: MockServer
    let provider: SttProvider
    let events: ReturnType<typeof collect>

    beforeEach(async () => {
      server = new MockServer()
      fx.serve(server)
      await server.start()
      provider = createSttProvider(fx.id, KEY, { baseUrl: server.url(fx.path), random: () => 0 })
      events = collect(provider)
    })

    afterEach(async () => {
      await provider.stop().catch(() => {})
      await server.stop()
    })

    /** Connects and waits until audio flows. */
    async function connectAndStream(): Promise<Conn> {
      await provider.start(OPTS)
      await until(() => server.conns.length === 1)
      const conn = server.conns[0]!
      provider.pushAudio(chunk())
      provider.pushAudio(chunk())
      await until(() => fx.audioFrames(conn) >= 2)
      return conn
    }

    it('connects with the right auth and setup, then streams audio', async () => {
      const conn = await connectAndStream()
      fx.checkHandshake(conn)
      fx.checkSetup(conn)
      expect(events.status.map((s) => s.state)).toContain('open')
    })

    it('emits partial results', async () => {
      const conn = await connectAndStream()
      await fx.beforeResults?.(provider, conn)
      fx.sendPartial(conn, 'hello wor')
      await until(() => events.partial.length === 1)
      expect(events.partial[0]).toMatchObject({ text: 'hello wor' })
      expect(events.partial[0]!.start).toBeGreaterThan(Date.now() - 60_000) // wall-clock time
    })

    it('emits final results and marks the end of the utterance', async () => {
      const conn = await connectAndStream()
      await fx.beforeResults?.(provider, conn)
      fx.sendFinal(conn, 'Hello world.')
      await until(() => events.final.some((f) => f.endOfUtterance === fx.finalEndsUtterance))
      expect(events.final.filter((f) => f.text).map((f) => f.text)).toEqual(['Hello world.'])
    })

    it('reconnects after a drop and replays audio sent while offline', async () => {
      const conn = await connectAndStream()
      fx.dropConnection(conn)
      await until(() => events.status.some((s) => s.state === 'reconnecting'))
      expect(events.error.at(-1)).toMatchObject({ fatal: false })

      provider.pushAudio(chunk(1234)) // offline: buffered
      await until(() => server.conns.length === 2, 5000)
      const second = server.conns[1]!
      await until(() => fx.audioFrames(second) >= 1, 5000)
      fx.checkHandshake(second)
      if (fx.id !== 'openai') {
        // Binary providers: the replayed frame is our chunk.
        expect(second.binary.at(-1)!.readInt16LE(0)).toBe(1234)
      }
    }, 15_000)

    it('reports a fatal error (bad key) once, without a retry loop', async () => {
      if (fx.fatalTiming === 'before-connect') {
        fx.triggerFatal(server)
        await provider.start(OPTS)
      } else {
        await provider.start(OPTS)
        await until(() => server.conns.length === 1)
        await new Promise((r) => setTimeout(r, 100)) // let setup finish
        fx.triggerFatal(server, server.conns[0])
      }
      await until(() => events.error.some((e) => e.fatal))
      expect(events.error.find((e) => e.fatal)!.message).toMatch(fx.fatalMessage)
      const connections = server.conns.length
      await new Promise((r) => setTimeout(r, 1500)) // longer than the first backoff
      expect(server.conns.length).toBe(connections)
      expect(events.status.at(-1)).toEqual({ state: 'closed' })
    }, 10_000)

    it('stops gracefully: sends its close request and closes', async () => {
      const conn = await connectAndStream()
      await provider.stop()
      expect(events.status.at(-1)).toEqual({ state: 'closed' })
      const closeRequest: Record<SttProviderId, (c: Conn) => boolean> = {
        deepgram: (c) => c.texts.includes('{"type":"CloseStream"}'),
        'deepgram-flux': (c) => c.texts.includes('{"type":"CloseStream"}'),
        assemblyai: (c) => c.texts.includes('{"type":"Terminate"}'),
        speechmatics: (c) =>
          c
            .json()
            .some((m) => m['message'] === 'EndOfStream' && typeof m['last_seq_no'] === 'number'),
        openai: (c) => c.texts.some((t) => t.includes('input_audio_buffer.commit'))
      }
      expect(closeRequest[fx.id](conn)).toBe(true)
    })
  }
)

describe('real-service quirks (seen against the live endpoints)', () => {
  let server: MockServer
  beforeEach(async () => {
    server = new MockServer()
    await server.start()
  })
  afterEach(async () => {
    await server.stop()
  })

  it('AssemblyAI: uses the Error message text when the close reason only says "see Error message"', async () => {
    server.onConnect = (conn) => {
      send(conn, {
        type: 'Error',
        error_code: 1008,
        error: 'Unauthorized Connection: Invalid API key'
      })
      conn.ws.close(1008, 'See Error message for details.')
    }
    const provider = createSttProvider('assemblyai', KEY, { baseUrl: server.url('/v3/ws') })
    const events = collect(provider)
    await provider.start(OPTS)
    await until(() => events.error.some((e) => e.fatal))
    expect(events.error.find((e) => e.fatal)!.message).toMatch(/Invalid API key/)
    await provider.stop()
    expect(events.status.filter((s) => s.state === 'closed')).toHaveLength(1)
  })

  it('OpenAI: never shows the provider text for a bad key (it echoes part of the key)', async () => {
    server.onConnect = (conn) =>
      send(conn, {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          code: 'invalid_api_key',
          message: `Incorrect API key provided: ${KEY.slice(0, 8)}***`
        }
      })
    const provider = createSttProvider('openai', KEY, { baseUrl: server.url('/v1/realtime') })
    const events = collect(provider)
    await provider.start(OPTS)
    await until(() => events.error.some((e) => e.fatal))
    const message = events.error.find((e) => e.fatal)!.message
    expect(message).toBe('OpenAI rejected the API key. Check it in Settings > API keys.')
    expect(message).not.toContain(KEY.slice(0, 8))
    await provider.stop()
  })
})
