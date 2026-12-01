import { describe, expect, it } from 'vitest'
import type { TranscriptUpdate, TurnEvent } from '@shared/transcript'
import { CONTEXT_TURNS, TurnManager } from './transcript'

function setup() {
  const updates: TranscriptUpdate[] = []
  const turns: TurnEvent[] = []
  let n = 0
  const tm = new TurnManager(
    (u) => updates.push(u),
    () => `t${++n}`
  )
  tm.onTurn((e) => turns.push(e))
  return { tm, updates, turns }
}

const text = (t: string, start: number, end: number) => ({ text: t, start, end, confidence: 0.9 })

describe('TurnManager with turn detection (Flux)', () => {
  it('follows start, eager end, resumed and end, and records speech_end / eot_received', () => {
    const { tm, updates, turns } = setup()
    tm.handleStartOfTurn('them', { turnIndex: 0, start: 1000 })
    tm.handlePartial('them', text('How would', 1000, 1400))
    tm.handleEagerEndOfTurn('them', {
      turnIndex: 0,
      transcript: 'How would',
      start: 1000,
      speechEnd: 1400
    })
    tm.handleTurnResumed('them')
    tm.handlePartial('them', text('How would you scale it', 1000, 2200))
    tm.handleEagerEndOfTurn('them', {
      turnIndex: 0,
      transcript: 'How would you scale it',
      start: 1000,
      speechEnd: 2200
    })
    tm.handleEndOfTurn('them', {
      turnIndex: 0,
      transcript: 'How would you scale it?',
      start: 1000,
      speechEnd: 2200,
      eotReceivedAt: 2650,
      trigger: 'model',
      confidence: 0.9
    })
    tm.handleFinal('them', { ...text('How would you scale it?', 1000, 2200), endOfUtterance: true })

    expect(turns).toEqual([
      { type: 'start', speaker: 'them', turnIndex: 0 },
      { type: 'eager', speaker: 'them', turnIndex: 0, text: 'How would', speechEndAt: 1400 },
      { type: 'resumed', speaker: 'them', turnIndex: 0 },
      {
        type: 'eager',
        speaker: 'them',
        turnIndex: 0,
        text: 'How would you scale it',
        speechEndAt: 2200
      },
      {
        type: 'end',
        speaker: 'them',
        turnIndex: 0,
        text: 'How would you scale it?',
        start: 1000,
        end: 2200,
        speechEndAt: 2200,
        eotReceivedAt: 2650
      }
    ])
    // One segment per turn, streamed as it grows, final at the end.
    const last = updates.at(-1)
    expect(last).toEqual({
      type: 'upsert',
      segment: {
        id: 't1',
        speaker: 'them',
        text: 'How would you scale it?',
        start: 1000,
        end: 2200,
        isFinal: true,
        turnIndex: 0,
        speechEndAt: 2200,
        eotReceivedAt: 2650,
        finalWords: 5
      }
    })
    expect(new Set(updates.map((u) => (u.type === 'upsert' ? u.segment.id : '')))).toEqual(
      new Set(['t1'])
    )
  })

  it('numbers turns across both speakers and orders them by start time', () => {
    const { tm } = setup()
    const say = (speaker: 'them' | 'me', words: string, start: number, end: number) => {
      tm.handleStartOfTurn(speaker, { turnIndex: 0, start })
      tm.handleFinal(speaker, { ...text(words, start, end), endOfUtterance: true })
    }
    say('them', 'Tell me about yourself.', 1000, 2000)
    say('me', 'Sure.', 2500, 2800)
    // A late-arriving turn that started earlier still lands in time order.
    say('them', 'Take your time.', 2400, 2900)
    expect(tm.getTurns()).toEqual([
      {
        turnIndex: 0,
        speaker: 'them',
        text: 'Tell me about yourself.',
        start: 1000,
        end: 2000,
        final: true
      },
      {
        turnIndex: 2,
        speaker: 'them',
        text: 'Take your time.',
        start: 2400,
        end: 2900,
        final: true
      },
      { turnIndex: 1, speaker: 'me', text: 'Sure.', start: 2500, end: 2800, final: true }
    ])
  })

  it('drops a turn that only ever had partials', () => {
    const { tm, updates, turns } = setup()
    tm.handleStartOfTurn('them', { turnIndex: 0, start: 1000 })
    tm.handlePartial('them', text('uh', 1000, 1200))
    tm.close('them')
    expect(updates.at(-1)).toEqual({ type: 'remove', id: 't1' })
    expect(turns.map((t) => t.type)).toEqual(['start'])
  })

  it('reset starts numbering again', () => {
    const { tm } = setup()
    tm.handleFinal('me', { ...text('One.', 0, 100), endOfUtterance: true })
    tm.reset('s2')
    tm.handleFinal('me', { ...text('Two.', 200, 300), endOfUtterance: true })
    expect(tm.getTurns().map((t) => t.turnIndex)).toEqual([0])
  })
})

describe('TurnManager confirmed words', () => {
  it('tells the overlay how many words are confirmed, so the interim tail can be italic', () => {
    const { tm, updates } = setup()
    tm.handleFinal('them', { ...text('We have ten', 0, 500), endOfUtterance: false })
    tm.handlePartial('them', text('million users', 500, 900))
    const live = updates.at(-1)
    expect(live).toMatchObject({
      type: 'upsert',
      segment: { text: 'We have ten million users', finalWords: 3, isFinal: false }
    })
    tm.handleFinal('them', { ...text('million users.', 500, 900), endOfUtterance: true })
    expect(updates.at(-1)).toMatchObject({ segment: { finalWords: 5, isFinal: true } })
  })
})

describe('TurnManager without turn detection', () => {
  it('reports an end of turn when an utterance ends, with no eot time', () => {
    const { tm, turns } = setup()
    tm.handleFinal('them', { ...text('Hello.', 1000, 1500), endOfUtterance: true })
    expect(turns).toEqual([
      {
        type: 'end',
        speaker: 'them',
        turnIndex: 0,
        text: 'Hello.',
        start: 1000,
        end: 1500,
        speechEndAt: null,
        eotReceivedAt: null
      }
    ])
  })
})

describe('rolling LLM context window', () => {
  it('keeps the last ~6 turns, including one still in progress', () => {
    const { tm } = setup()
    for (let i = 0; i < 9; i++) {
      tm.handleFinal(i % 2 ? 'me' : 'them', {
        ...text(`Line ${i}.`, i * 1000, i * 1000 + 500),
        endOfUtterance: true
      })
    }
    tm.handlePartial('them', text('And what', 9000, 9300))
    const recent = tm.getRecentTurns()
    expect(CONTEXT_TURNS).toBe(6)
    expect(recent.map((t) => t.text)).toEqual([
      'Line 4.',
      'Line 5.',
      'Line 6.',
      'Line 7.',
      'Line 8.',
      'And what'
    ])
    expect(recent.at(-1)!.final).toBe(false)
  })
})
