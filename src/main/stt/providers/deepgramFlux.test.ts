import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeTurnSensitivity, FLUX_DEFAULTS, fluxSettingsFor } from '@shared/stt'
import { StreamingSttProvider, type AdapterContext, type SocketLike } from '../streaming'
import type { SttEvents } from '../types'
import {
  buildFluxUrl,
  DeepgramFluxAdapter,
  FLUX_MAX_KEYTERMS,
  fluxKeyterms,
  fluxThresholds
} from './deepgramFlux'

const turnInfo = (event: string, transcript: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'TurnInfo',
    request_id: 'r',
    sequence_id: 1,
    event,
    turn_index: 3,
    audio_window_start: 0,
    audio_window_end: 2,
    transcript,
    words: transcript
      ? [
          { word: 'how', confidence: 0.9, start: 0.32, end: 0.5 },
          { word: 'are', confidence: 0.9, start: 0.55, end: 0.7 },
          { word: 'you', confidence: 0.9, start: 0.72, end: 1.04 }
        ]
      : [],
    end_of_turn_confidence: 0.83,
    ...extra
  })

function ctx(): AdapterContext & { sent: string[] } {
  const sent: string[] = []
  return { sent, position: () => 0, send: (t) => sent.push(t) }
}

describe('Flux settings and URL', () => {
  it('uses the spec defaults: eager 0.55, eot 0.78, timeout 5000 ms', () => {
    expect(fluxThresholds()).toEqual(FLUX_DEFAULTS)
    expect(FLUX_DEFAULTS).toEqual({
      eagerEotThreshold: 0.55,
      eotThreshold: 0.78,
      eotTimeoutMs: 5000
    })
  })

  it('maps the turn sensitivity slider to Flux thresholds (0.5 = the defaults)', () => {
    expect(fluxSettingsFor(0.5)).toEqual(FLUX_DEFAULTS)
    expect(fluxSettingsFor(0)).toEqual({
      eotThreshold: 0.9,
      eagerEotThreshold: 0.67,
      eotTimeoutMs: 7000
    })
    expect(fluxSettingsFor(1)).toEqual({
      eotThreshold: 0.66,
      eagerEotThreshold: 0.43,
      eotTimeoutMs: 3000
    })
    // Always inside Flux's ranges, eager below eot.
    for (let s = 0; s <= 1; s += 0.05) {
      const f = fluxSettingsFor(s)
      expect(fluxThresholds(f)).toEqual(f)
      expect(f.eagerEotThreshold).toBeLessThan(f.eotThreshold)
    }
    expect(describeTurnSensitivity(0.5)).toBe('0.78 · 700 ms')
  })

  it('connects with the thresholds for the session’s turn sensitivity', () => {
    const q = new URL(
      new DeepgramFluxAdapter().url({
        language: 'en',
        keywords: [],
        source: 'system',
        turnSensitivity: 1
      })
    ).searchParams
    expect(q.get('eot_threshold')).toBe('0.66')
    expect(q.get('eager_eot_threshold')).toBe('0.43')
    expect(q.get('eot_timeout_ms')).toBe('3000')
  })

  it("clamps to Flux's documented ranges, keeping eager <= eot", () => {
    expect(
      fluxThresholds({ eotThreshold: 0.2, eagerEotThreshold: 0.95, eotTimeoutMs: 10 })
    ).toEqual({ eotThreshold: 0.5, eagerEotThreshold: 0.5, eotTimeoutMs: 500 })
    expect(
      fluxThresholds({ eotThreshold: 1.5, eagerEotThreshold: 0.1, eotTimeoutMs: 1e9 })
    ).toEqual({ eotThreshold: 1, eagerEotThreshold: 0.3, eotTimeoutMs: 60_000 })
  })

  it('sends one keyterm parameter per term, phrases included, deduplicated, at most 100', () => {
    const url = new URL(
      buildFluxUrl({ keywords: ['Acme', ' Jane  Doe ', 'acme', ''] }, FLUX_DEFAULTS)
    )
    expect(url.origin + url.pathname).toBe('wss://api.deepgram.com/v2/listen')
    expect(url.searchParams.getAll('keyterm')).toEqual(['Acme', 'Jane Doe'])
    expect(url.search).toContain('keyterm=Jane+Doe')
    const many = Array.from({ length: 150 }, (_, i) => `term${i}`)
    expect(fluxKeyterms(many)).toHaveLength(FLUX_MAX_KEYTERMS)
  })
})

describe('DeepgramFluxAdapter messages', () => {
  it('is ready on Connected', () => {
    const a = new DeepgramFluxAdapter()
    expect(a.onOpen()).toBe(false) // waits for Connected
    expect(a.handleMessage(JSON.stringify({ type: 'Connected', request_id: 'r' }))).toEqual([
      { type: 'ready' }
    ])
  })

  it('maps the turn lifecycle, with speech_end = the last word end', () => {
    const a = new DeepgramFluxAdapter()
    const turn = { turnIndex: 3, transcript: 'how are you', start: 0.32, end: 1.04 }
    const partial = { type: 'partial', text: 'how are you', start: 0.32, end: 1.04 }
    expect(a.handleMessage(turnInfo('StartOfTurn', 'how are you'))).toEqual([
      { type: 'turn', event: 'start', ...turn },
      partial
    ])
    expect(a.handleMessage(turnInfo('Update', 'how are you'))).toEqual([partial])
    expect(a.handleMessage(turnInfo('EagerEndOfTurn', 'how are you'))).toEqual([
      { type: 'turn', event: 'eager', ...turn },
      partial
    ])
    expect(a.handleMessage(turnInfo('TurnResumed', 'how are you'))).toEqual([
      { type: 'turn', event: 'resumed', ...turn },
      partial
    ])
    expect(a.handleMessage(turnInfo('EndOfTurn', 'how are you', { trigger: 'model' }))).toEqual([
      { type: 'turn', event: 'end', ...turn, confidence: 0.83, trigger: 'model' },
      { type: 'final', text: 'how are you', start: 0.32, end: 1.04, endOfUtterance: true }
    ])
  })

  it('falls back to the audio window when words have no times', () => {
    const a = new DeepgramFluxAdapter()
    const raw = JSON.stringify({
      type: 'TurnInfo',
      event: 'Update',
      turn_index: 0,
      audio_window_start: '1.5',
      audio_window_end: '2.25',
      transcript: 'hi',
      words: [{ word: 'hi', confidence: 0.9 }],
      end_of_turn_confidence: 0.1
    })
    expect(a.handleMessage(raw)).toEqual([{ type: 'partial', text: 'hi', start: 1.5, end: 2.25 }])
  })

  it('reports errors and failed Configure without dropping the stream', () => {
    const a = new DeepgramFluxAdapter()
    expect(
      a.handleMessage(JSON.stringify({ type: 'Error', code: 'X', description: 'boom' }))
    ).toEqual([{ type: 'error', message: 'Deepgram Flux: boom', fatal: false }])
    expect(
      a.handleMessage(
        JSON.stringify({ type: 'ConfigureFailure', code: 'BAD', description: 'too many' })
      )[0]
    ).toMatchObject({ type: 'error', fatal: false })
    expect(a.handleMessage(JSON.stringify({ type: 'Warning', code: 'W' }))).toEqual([])
    expect(a.handleMessage('not json')).toEqual([])
  })

  it('treats bad keys and bad parameters as fatal', () => {
    const a = new DeepgramFluxAdapter()
    expect(a.describeHttpError(401).fatal).toBe(true)
    expect(a.describeHttpError(400).fatal).toBe(true)
    expect(a.describeHttpError(503).fatal).toBe(false)
  })

  it('sends new keyterms live with Configure', () => {
    const a = new DeepgramFluxAdapter()
    const c = ctx()
    expect(a.configure({ language: 'en', keywords: ['Acme', 'Bob'], source: 'system' }, c)).toBe(
      true
    )
    expect(JSON.parse(c.sent[0]!)).toEqual({ type: 'Configure', keyterms: ['Acme', 'Bob'] })
  })
})

describe('DeepgramFluxAdapter forced end of turn', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // Flux already heard 800 ms hangover + 400 ms flush silence, so the backstop fires at the
  // point its own 5 s eot_timeout_ms would have.
  const FORCE_AFTER = FLUX_DEFAULTS.eotTimeoutMs - 1200

  it('sends ForceEndTurn if the turn is still open when Flux would have timed out', () => {
    const a = new DeepgramFluxAdapter()
    const c = ctx()
    a.handleMessage(turnInfo('StartOfTurn', 'how are you'))
    a.flush(c)
    vi.advanceTimersByTime(FORCE_AFTER - 1)
    expect(c.sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(c.sent).toEqual(['{"type":"ForceEndTurn"}'])
  })

  it('does not force when Flux ends the turn itself, or the user keeps talking', () => {
    const ended = new DeepgramFluxAdapter()
    const c1 = ctx()
    ended.handleMessage(turnInfo('StartOfTurn', 'hi'))
    ended.flush(c1)
    ended.handleMessage(turnInfo('EndOfTurn', 'hi'))
    vi.advanceTimersByTime(FORCE_AFTER * 2)
    expect(c1.sent).toEqual([])

    const resumed = new DeepgramFluxAdapter()
    const c2 = ctx()
    resumed.handleMessage(turnInfo('StartOfTurn', 'hi'))
    resumed.flush(c2)
    resumed.encodeAudio(new Int16Array(640)) // silence (keep-alive) doesn't count
    vi.advanceTimersByTime(1000)
    resumed.encodeAudio(new Int16Array(640).fill(300)) // speech again
    vi.advanceTimersByTime(FORCE_AFTER * 2)
    expect(c2.sent).toEqual([])
  })

  it('does nothing on flush outside a turn', () => {
    const a = new DeepgramFluxAdapter()
    const c = ctx()
    a.flush(c)
    vi.advanceTimersByTime(FORCE_AFTER * 2)
    expect(c.sent).toEqual([])
  })
})

// --- With the streaming engine ----------------------------------------------------------

class FakeSocket extends EventEmitter implements SocketLike {
  readyState = 0
  sent: (string | Buffer)[] = []
  send(data: string | Buffer): void {
    this.sent.push(data)
  }
  ping(): void {}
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
  server(data: string): void {
    this.emit('message', Buffer.from(data), false)
  }
  audio(): Buffer[] {
    return this.sent.filter((d): d is Buffer => Buffer.isBuffer(d))
  }
}

describe('Flux through the streaming engine', () => {
  let socket: FakeSocket
  let provider: StreamingSttProvider
  let events: Partial<{ [K in keyof SttEvents]: SttEvents[K][] }>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    provider = new StreamingSttProvider(new DeepgramFluxAdapter(), 'key', {
      createSocket: () => (socket = new FakeSocket())
    })
    events = {}
    for (const name of [
      'partial',
      'final',
      'startOfTurn',
      'endOfTurn',
      'eagerEndOfTurn'
    ] as const) {
      provider.on(name, (p) => ((events[name] ??= []) as unknown[]).push(p))
    }
    void provider.start({ language: 'en', keywords: ['Acme'], source: 'system' })
    socket.open()
    socket.server(JSON.stringify({ type: 'Connected' }))
  })
  afterEach(() => vi.useRealTimers())

  it('joins 40 ms frames into the recommended 80 ms chunks', () => {
    provider.pushAudio(new Int16Array(640).fill(1), 1_000_000)
    expect(socket.audio()).toHaveLength(0)
    provider.pushAudio(new Int16Array(640).fill(2), 1_000_040)
    expect(socket.audio().map((b) => b.length)).toEqual([2560])
  })

  it('maps turn times to wall clock: speech_end from the last word, eot_received on arrival', () => {
    // 1.2 s of audio captured from t = 1,000,000.
    for (let i = 0; i < 15; i++)
      provider.pushAudio(new Int16Array(1280).fill(5), 1_000_000 + i * 80)
    vi.setSystemTime(1_001_500)
    socket.server(turnInfo('EndOfTurn', 'how are you'))
    const eot = events.endOfTurn![0]!
    expect(eot).toMatchObject({ turnIndex: 3, transcript: 'how are you', trigger: 'model' })
    expect(eot.start).toBe(1_000_320)
    expect(eot.speechEnd).toBe(1_001_040)
    expect(eot.eotReceivedAt).toBe(1_001_500)
    expect(events.final![0]).toMatchObject({ text: 'how are you', endOfUtterance: true })
  })

  it('keeps the socket alive with short silence (Flux has no KeepAlive message)', () => {
    vi.advanceTimersByTime(5000)
    const audio = socket.audio()
    expect(audio).toHaveLength(1)
    expect(audio[0]!.length).toBe(2560) // 80 ms
    expect(audio[0]!.every((b) => b === 0)).toBe(true)
    expect(socket.sent.filter((d) => typeof d === 'string')).toEqual([])
  })

  it('sends trailing silence on flush so Flux hears the pause', () => {
    provider.pushAudio(new Int16Array(640).fill(9), 1_000_000) // held: under 80 ms
    socket.server(turnInfo('StartOfTurn', 'how are you'))
    provider.flush()
    const samples = socket.audio().reduce((n, b) => n + b.length / 2, 0)
    expect(samples).toBe(640 + 400 * 16) // the held frame + 400 ms of silence
  })

  it('takes a new turn sensitivity live with Configure thresholds', () => {
    expect(provider.updateTurnSensitivity(0)).toBe(true)
    const texts = socket.sent.filter((d): d is string => typeof d === 'string')
    expect(JSON.parse(texts.at(-1)!)).toEqual({
      type: 'Configure',
      thresholds: { eager_eot_threshold: 0.67, eot_threshold: 0.9, eot_timeout_ms: 7000 }
    })
  })

  it('takes new keyterms on the live connection', () => {
    expect(provider.updateKeywords(['Acme', 'Globex'])).toBe(true)
    const texts = socket.sent.filter((d): d is string => typeof d === 'string')
    expect(JSON.parse(texts.at(-1)!)).toEqual({ type: 'Configure', keyterms: ['Acme', 'Globex'] })
  })
})
