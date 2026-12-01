/**
 * SttSession against mocked WebSocket servers: turn events from our TurnDetector (Nova-3 has
 * none of its own), Flux's native turns passing through, and failover to the next provider
 * on a fatal error, on repeated reconnects, and when partials stop while the user talks.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AudioSource } from '@shared/audio'
import type { SttProviderId } from '@shared/stt'
import { createSttProvider } from './providers'
import { SttSession, type FailoverInfo } from './session'
import { MockServer, send, until, type Conn } from './testing/mockServer'
import type { SttEvents } from './types'

const KEY = 'test-key'
const PATHS: Partial<Record<SttProviderId, string>> = {
  deepgram: '/v1/listen',
  'deepgram-flux': '/v2/listen',
  assemblyai: '/v3/ws'
}

type Logged = { source: AudioSource; event: keyof SttEvents; payload: unknown }

/** Mock servers per provider, each speaking just enough of its protocol. */
async function servers(ids: SttProviderId[]) {
  const map = new Map<SttProviderId, MockServer>()
  for (const id of ids) {
    const server = new MockServer()
    if (id === 'assemblyai') {
      server.onConnect = (conn) => send(conn, { type: 'Begin', id: 's', expires_at: 0 })
    }
    if (id === 'deepgram-flux') {
      server.onConnect = (conn) => send(conn, { type: 'Connected', request_id: 'r' })
    }
    server.onMessage = (conn, text) => {
      if (text.includes('CloseStream') || text.includes('Terminate')) conn.ws.close(1000)
    }
    await server.start()
    map.set(id, server)
  }
  return map
}

describe('SttSession (mocked ws servers)', () => {
  let mocks: Map<SttProviderId, MockServer>
  let session: SttSession
  let log: Logged[]
  let failovers: FailoverInfo[]
  let exhausted: string[]

  function start(chain: SttProviderId[], opts: { stallMs?: number; maxReconnects?: number } = {}) {
    log = []
    failovers = []
    exhausted = []
    session = new SttSession({
      chain,
      createProvider: (id) =>
        createSttProvider(id, KEY, { baseUrl: mocks.get(id)!.url(PATHS[id]!), random: () => 0 }),
      startOptions: (source) => ({ language: 'en', keywords: [], source }),
      sink: {
        event: (source, event, payload) => log.push({ source, event, payload }),
        failover: (info) => failovers.push(info),
        exhausted: (message) => exhausted.push(message)
      },
      ...opts
    })
  }

  afterEach(async () => {
    await session?.stop()
    for (const server of mocks.values()) await server.stop()
  })

  const events = (type: keyof SttEvents) => log.filter((l) => l.event === type)
  const turnTypes = () =>
    log
      .map((l) => l.event)
      .filter((e) => ['startOfTurn', 'eagerEndOfTurn', 'turnResumed', 'endOfTurn'].includes(e))
  const pcm = () => new Int16Array(640).fill(400)

  /** Opens the system source and waits until audio reaches the given server. */
  async function connect(server: MockServer, index = 0): Promise<Conn> {
    session.push('system', pcm(), Date.now() - 40)
    session.push('system', pcm(), Date.now())
    await until(() => server.conns.length > index && server.conns[index]!.binary.length >= 1)
    return server.conns[index]!
  }

  /** Simulated frames: `ms` of voiced or silent audio, timestamped from `from`. */
  function frames(from: number, ms: number, voiced: boolean): number {
    let t = from
    for (let i = 0; i < ms / 40; i++) {
      t += 40
      session.frame('system', voiced, t)
    }
    return t
  }

  describe('turn events from the TurnDetector (Nova-3)', () => {
    beforeEach(async () => {
      mocks = await servers(['deepgram'])
      start(['deepgram'])
    })

    it('partials and finals pass through; silence gives eager end, then end of turn', async () => {
      const conn = await connect(mocks.get('deepgram')!)
      const t0 = Date.now()
      let t = frames(t0, 600, true)
      send(conn, {
        type: 'Results',
        start: 0,
        duration: 0.6,
        is_final: false,
        channel: { alternatives: [{ transcript: 'how would you' }] }
      })
      await until(() => events('partial').length === 1)
      send(conn, {
        type: 'Results',
        start: 0,
        duration: 0.6,
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: 'How would you scale it?', confidence: 0.9 }] }
      })
      await until(() => events('final').length === 1)
      // The provider's end of utterance doesn't close the turn: the detector does.
      expect(events('final')[0]!.payload).toMatchObject({ endOfUtterance: false })

      t = frames(t, 240, false)
      expect(turnTypes()).toEqual(['startOfTurn', 'eagerEndOfTurn'])
      frames(t, 400, false)
      expect(turnTypes()).toEqual(['startOfTurn', 'eagerEndOfTurn', 'endOfTurn'])
      expect(events('endOfTurn')[0]!.payload).toMatchObject({
        transcript: 'How would you scale it?',
        trigger: 'silence'
      })
      expect(events('final').at(-1)!.payload).toMatchObject({ endOfUtterance: true })
    })

    it('reports turnResumed when the speaker goes on after an eager end', async () => {
      const conn = await connect(mocks.get('deepgram')!)
      let t = frames(Date.now(), 400, true)
      send(conn, {
        type: 'Results',
        start: 0,
        duration: 0.4,
        is_final: true,
        channel: { alternatives: [{ transcript: 'we have ten million users', confidence: 0.9 }] }
      })
      await until(() => events('final').length === 1)
      t = frames(t, 400, false)
      frames(t, 160, true)
      expect(turnTypes()).toEqual(['startOfTurn', 'eagerEndOfTurn', 'turnResumed'])
    })
  })

  describe('native turns (Flux)', () => {
    beforeEach(async () => {
      mocks = await servers(['deepgram-flux'])
      start(['deepgram-flux'])
    })

    it("passes Flux's own turn events through, without a TurnDetector", async () => {
      session.ensure('system')
      const server = mocks.get('deepgram-flux')!
      await until(() => server.conns.length === 1)
      const conn = server.conns[0]!
      const info = (event: string, transcript: string) =>
        send(conn, {
          type: 'TurnInfo',
          event,
          turn_index: 0,
          audio_window_start: 0,
          audio_window_end: 1,
          transcript,
          words: [],
          end_of_turn_confidence: 0.9
        })
      await new Promise((r) => setTimeout(r, 50))
      info('StartOfTurn', 'hi')
      info('EagerEndOfTurn', 'hi there')
      info('TurnResumed', 'hi there')
      info('EndOfTurn', 'hi there friend')
      await until(() => events('endOfTurn').length === 1)
      frames(Date.now(), 2000, false) // silence frames don't add turn events
      expect(turnTypes()).toEqual(['startOfTurn', 'eagerEndOfTurn', 'turnResumed', 'endOfTurn'])
    })
  })

  describe('failover', () => {
    beforeEach(async () => {
      mocks = await servers(['deepgram', 'assemblyai'])
    })

    it('switches to the next provider on a fatal error and keeps transcribing', async () => {
      mocks.get('deepgram')!.rejectWith = 401
      start(['deepgram', 'assemblyai'])
      session.push('system', pcm(), Date.now())
      await until(() => failovers.length === 1)
      expect(failovers[0]).toMatchObject({ from: 'deepgram', to: 'assemblyai' })
      expect(failovers[0]!.reason).toMatch(/rejected the API key/)
      expect(session.providerId).toBe('assemblyai')

      const conn = await connect(mocks.get('assemblyai')!)
      send(conn, {
        type: 'Turn',
        turn_order: 0,
        end_of_turn: false,
        transcript: 'still here',
        words: [{ text: 'still', start: 0, end: 300, confidence: 0.9, word_is_final: false }]
      })
      await until(() => events('partial').length === 1)
      expect(events('partial')[0]!.payload).toMatchObject({ text: 'still here' })
      expect(exhausted).toEqual([])
    })

    it('switches when partials stop for 4 s while the audio shows speech', async () => {
      start(['deepgram', 'assemblyai'])
      await connect(mocks.get('deepgram')!) // connected, but it never answers
      await until(() =>
        events('status').some((s) => (s.payload as { state: string }).state === 'open')
      )
      // The first voiced frame starts the clock; 4 s after it, still no partial.
      const t = frames(Date.now(), 4000, true)
      expect(failovers).toEqual([])
      frames(t, 40, true)
      expect(failovers).toHaveLength(1)
      expect(failovers[0]).toMatchObject({ from: 'deepgram', to: 'assemblyai' })
      expect(failovers[0]!.reason).toMatch(/no transcript for 4 s/)
      // The source reconnects on the new provider.
      await until(() => mocks.get('assemblyai')!.conns.length === 1)
    })

    it('does not switch while partials keep coming, or while the user is silent', async () => {
      start(['deepgram', 'assemblyai'])
      const conn = await connect(mocks.get('deepgram')!)
      await until(() =>
        events('status').some((s) => (s.payload as { state: string }).state === 'open')
      )
      let t = Date.now()
      for (let i = 0; i < 4; i++) {
        t = frames(t, 1500, true)
        send(conn, {
          type: 'Results',
          start: 0,
          duration: 1,
          is_final: false,
          channel: { alternatives: [{ transcript: `part ${i}` }] }
        })
        await until(() => events('partial').length === i + 1)
      }
      frames(t, 8000, false)
      expect(failovers).toEqual([])
    })

    it('switches after repeated failed reconnects', async () => {
      start(['deepgram', 'assemblyai'], { maxReconnects: 2 })
      const server = mocks.get('deepgram')!
      const conn = await connect(server)
      server.rejectWith = 503 // reconnects will fail (not fatal)
      conn.ws.close(1011, 'boom')
      await until(() => failovers.length === 1, 8000)
      expect(failovers[0]!.reason).toMatch(/failed to reconnect 2 times/)
    }, 12_000)

    it('gives up when the last provider fails for good', async () => {
      mocks.get('deepgram')!.rejectWith = 401
      start(['deepgram'])
      session.push('system', pcm(), Date.now())
      await until(() => exhausted.length === 1)
      expect(exhausted[0]).toMatch(/Deepgram.*rejected the API key/)
      expect(failovers).toEqual([])
    })
  })
})
