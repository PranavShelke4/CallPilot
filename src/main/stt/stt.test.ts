import { describe, expect, it, vi } from 'vitest'
import type { TranscriptUpdate } from '@shared/transcript'
import { AudioClock } from './audioClock'
import { buildListenUrl, parseDeepgramMessage, toKeyterms } from './providers/deepgramProtocol'
import { estimateTokens, TranscriptManager } from './transcript'

describe('AudioClock', () => {
  it('maps stream time back to wall clock across gaps removed by the voice gate', () => {
    const clock = new AudioClock(16_000)
    // 0.3 s of speech at t=10.0s, then (after 5 s of silence that was never sent) 0.2 s at t=15.3s.
    clock.record(10_000, 1600)
    clock.record(10_100, 1600)
    clock.record(10_200, 1600)
    clock.record(15_300, 1600)
    clock.record(15_400, 1600)

    expect(clock.position).toBeCloseTo(0.5)
    expect(clock.toWall(0)).toBe(10_000)
    expect(clock.toWall(0.25)).toBe(10_250)
    expect(clock.toWall(0.3)).toBe(15_300) // stream second 0.3 is the second run
    expect(clock.toWall(0.45)).toBe(15_450)
  })

  it('restarts at zero after reset (new connection)', () => {
    const clock = new AudioClock(16_000)
    clock.record(1000, 1600)
    clock.reset()
    clock.record(9000, 1600)
    expect(clock.toWall(0.05)).toBe(9050)
  })
})

describe('Deepgram protocol', () => {
  it('builds the documented live-streaming URL', () => {
    const url = new URL(
      buildListenUrl({ language: 'en', keyterms: ['CallPilot', 'Acme Corp'], sampleRate: 16_000 })
    )
    expect(url.origin + url.pathname).toBe('wss://api.deepgram.com/v1/listen')
    const q = url.searchParams
    expect(Object.fromEntries([...q].filter(([k]) => k !== 'keyterm'))).toEqual({
      model: 'nova-3',
      language: 'en',
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
      endpointing: '300',
      utterance_end_ms: '1000',
      vad_events: 'true'
    })
    expect(q.getAll('keyterm')).toEqual(['CallPilot', 'Acme Corp']) // repeated parameter
    expect(q.has('keywords')).toBe(false) // Nova-2 parameter, not used with Nova-3
    expect(q.has('filler_words')).toBe(false)
  })

  it('keeps filler words when asked (the mic, English), not for multilingual', () => {
    const url = (language: string) =>
      new URL(buildListenUrl({ language, keyterms: [], sampleRate: 16_000, fillerWords: true }))
    expect(url('en').searchParams.get('filler_words')).toBe('true')
    expect(url('multi').searchParams.has('filler_words')).toBe(false)
  })

  it('cleans vocabulary into keyterms', () => {
    expect(toKeyterms(['  Acme  ', 'acme', 'Smith, John', 'a;b', ''])).toEqual([
      'Acme',
      'Smith John',
      'a b'
    ])
    expect(toKeyterms(Array.from({ length: 300 }, (_, i) => `term${i}`))).toHaveLength(100)
  })

  it('parses Results', () => {
    const msg = parseDeepgramMessage(
      JSON.stringify({
        type: 'Results',
        channel_index: [0, 1],
        duration: 1.5,
        start: 3.25,
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: ' Hello, world. ', confidence: 0.97, words: [] }] }
      })
    )
    expect(msg).toEqual({
      type: 'Results',
      transcript: 'Hello, world.',
      confidence: 0.97,
      start: 3.25,
      end: 4.75,
      isFinal: true,
      speechFinal: true
    })
  })

  it('parses UtteranceEnd, SpeechStarted, Metadata, Error and junk', () => {
    expect(
      parseDeepgramMessage('{"type":"UtteranceEnd","channel":[0,1],"last_word_end":2.4}')
    ).toEqual({
      type: 'UtteranceEnd',
      lastWordEnd: 2.4
    })
    expect(
      parseDeepgramMessage('{"type":"SpeechStarted","channel":[0],"timestamp":1.1}')
    ).toMatchObject({
      type: 'SpeechStarted'
    })
    expect(parseDeepgramMessage('{"type":"Metadata","request_id":"abc"}')).toEqual({
      type: 'Metadata',
      requestId: 'abc'
    })
    expect(parseDeepgramMessage('{"type":"Error","description":"bad"}')).toEqual({
      type: 'Error',
      description: 'bad'
    })
    expect(parseDeepgramMessage('not json')).toEqual({ type: 'Unknown' })
  })
})

describe('TranscriptManager', () => {
  const setup = () => {
    const updates: TranscriptUpdate[] = []
    let n = 0
    const tm = new TranscriptManager(
      (u) => updates.push(u),
      () => `seg${++n}`
    )
    return { tm, updates }
  }
  const at = (start: number, end = start + 500) => ({ start, end, confidence: 0.9 })

  it('turns partials and finals into one segment that closes at end of utterance', () => {
    const { tm, updates } = setup()
    tm.handlePartial('them', { text: 'hello', ...at(1000) })
    tm.handlePartial('them', { text: 'hello there', ...at(1000, 1600) })
    tm.handleFinal('them', { text: 'Hello there,', ...at(1000, 1700), endOfUtterance: false })
    tm.handlePartial('them', { text: 'how are', ...at(1700, 2000) })
    tm.handleFinal('them', { text: 'how are you?', ...at(1700, 2300), endOfUtterance: true })

    const texts = updates.map((u) =>
      u.type === 'upsert' ? `${u.segment.text}|${u.segment.isFinal}` : u.type
    )
    expect(texts).toEqual([
      'hello|false',
      'hello there|false',
      'Hello there,|false',
      'Hello there, how are|false',
      'Hello there, how are you?|true'
    ])
    expect(tm.getSegments()).toEqual([
      {
        id: 'seg1',
        speaker: 'them',
        text: 'Hello there, how are you?',
        start: 1000,
        end: 2300,
        isFinal: true,
        turnIndex: 0
      }
    ])
  })

  it('starts a new segment after the utterance ends', () => {
    const { tm } = setup()
    tm.handleFinal('me', { text: 'One.', ...at(0), endOfUtterance: true })
    tm.handleFinal('me', { text: 'Two.', ...at(3000), endOfUtterance: true })
    expect(tm.getSegments().map((s) => [s.id, s.text])).toEqual([
      ['seg1', 'One.'],
      ['seg2', 'Two.']
    ])
  })

  it('orders both speakers by when they spoke, even if results arrive out of order', () => {
    const { tm } = setup()
    tm.handleFinal('me', { text: 'I agree.', ...at(5000), endOfUtterance: true })
    tm.handleFinal('them', { text: 'Shall we start?', ...at(2000), endOfUtterance: true })
    tm.handleFinal('them', { text: 'Great.', ...at(7000), endOfUtterance: true })
    expect(tm.getSegments().map((s) => `${s.speaker}: ${s.text}`)).toEqual([
      'them: Shall we start?',
      'me: I agree.',
      'them: Great.'
    ])
  })

  it('keeps both speakers open at once (talking over each other)', () => {
    const { tm } = setup()
    tm.handlePartial('them', { text: 'so the plan', ...at(1000) })
    tm.handlePartial('me', { text: 'wait', ...at(1200) })
    tm.handleFinal('them', { text: 'So the plan is', ...at(1000), endOfUtterance: false })
    expect(tm.getSegments().map((s) => s.speaker)).toEqual(['them', 'me']) // in progress counts
    expect(tm.getContext()).toBe('Them: So the plan is\nMe: wait')
  })

  it('ignores an end-of-utterance with nothing open, and drops partial-only segments', () => {
    const { tm, updates } = setup()
    tm.handleFinal('them', { text: '', ...at(0), endOfUtterance: true })
    expect(updates).toEqual([])
    tm.handlePartial('me', { text: 'uh', ...at(100) })
    tm.closeAll()
    expect(updates.at(-1)).toEqual({ type: 'remove', id: 'seg1' })
    expect(tm.getSegments()).toEqual([])
  })

  it('builds a rolling context window of the most recent ~4,000 tokens', () => {
    const { tm } = setup()
    for (let i = 0; i < 400; i++) {
      tm.handleFinal(i % 2 ? 'me' : 'them', {
        text: `Sentence number ${i} with some words in it to take up space.`,
        ...at(i * 1000),
        endOfUtterance: true
      })
    }
    const context = tm.getContext(4000)
    expect(estimateTokens(context)).toBeLessThanOrEqual(4000)
    expect(estimateTokens(context)).toBeGreaterThan(3950) // filled to within one line
    expect(
      context.endsWith('Me: Sentence number 399 with some words in it to take up space.')
    ).toBe(true)
    expect(context).not.toContain('number 0 ')
    // The session record still has everything.
    expect(tm.getSegments()).toHaveLength(400)
  })

  it('trims a single oversized segment to its most recent text', () => {
    const { tm } = setup()
    tm.handleFinal('them', { text: 'word '.repeat(10_000).trim(), ...at(0), endOfUtterance: true })
    const context = tm.getContext(100)
    expect(context.startsWith('Them: …')).toBe(true)
    expect(estimateTokens(context)).toBeLessThanOrEqual(100)
  })

  it('reset clears the transcript and notifies the overlay', () => {
    const { tm, updates } = setup()
    tm.handleFinal('them', { text: 'Hi.', ...at(0), endOfUtterance: true })
    tm.reset('session-2')
    expect(tm.getSegments()).toEqual([])
    expect(updates.at(-1)).toEqual({ type: 'reset', sessionId: 'session-2' })
  })
})

describe('estimateTokens', () => {
  it('uses ~4 characters per token', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    vi.fn()
  })
})
