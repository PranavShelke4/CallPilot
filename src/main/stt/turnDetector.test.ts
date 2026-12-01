import { describe, expect, it } from 'vitest'
import { TURN_DETECTOR_DEFAULTS, turnTimings } from '@shared/stt'
import type { SttEvents } from './types'
import { FACTOR, isQuestionShaped, silenceFactor, TurnDetector } from './turnDetector'

type Logged = { [K in keyof SttEvents]: { event: K; payload: SttEvents[K] } }[keyof SttEvents]

const FRAME = 40

function setup(timings = TURN_DETECTOR_DEFAULTS) {
  const log: Logged[] = []
  let clock = 0
  const d = new TurnDetector(
    (event, payload) => log.push({ event, payload } as Logged),
    timings,
    () => clock
  )
  let t = 0
  /** Feeds `ms` of frames, voiced or silent, advancing the clock with them. */
  const frames = (ms: number, voiced: boolean) => {
    for (let i = 0; i < ms / FRAME; i++) {
      t += FRAME
      clock = t
      d.handleFrame(voiced, t)
    }
  }
  const types = () => log.map((l) => l.event).filter((e) => e !== 'partial' && e !== 'final')
  const at = () => t
  return { d, log, frames, types, at }
}

const partial = (text: string, start = 0, end = start + 500) => ({
  text,
  start,
  end,
  confidence: 0.9
})
const final = (text: string, start = 0, end = start + 500, endOfUtterance = false) => ({
  ...partial(text, start, end),
  endOfUtterance
})

/** Silence (ms) after which `type` first appeared. */
function firstAt(s: ReturnType<typeof setup>, type: keyof SttEvents, speechEnd: number) {
  const before = s.log.length
  for (let ms = FRAME; ms <= 5000; ms += FRAME) {
    s.frames(FRAME, false)
    if (s.log.slice(before).some((l) => l.event === type)) return s.at() - speechEnd
  }
  return null
}

describe('TurnDetector timing', () => {
  it('eager end at 350 ms of silence, end at 700 ms (plain text, final in)', () => {
    const s = setup()
    s.frames(400, true)
    s.d.handlePartial(partial('we were discussing the roadmap'))
    s.d.handleFinal(final('we were discussing the roadmap'))
    const speechEnd = s.at()
    expect(firstAt(s, 'eagerEndOfTurn', speechEnd)).toBe(360) // first frame at >= 350
    expect(firstAt(s, 'endOfTurn', speechEnd)).toBe(720)
    expect(s.types()).toEqual(['startOfTurn', 'eagerEndOfTurn', 'endOfTurn'])
    const end = s.log.find((l) => l.event === 'endOfTurn')!.payload as SttEvents['endOfTurn']
    expect(end).toMatchObject({
      turnIndex: 0,
      transcript: 'we were discussing the roadmap',
      speechEnd,
      trigger: 'silence'
    })
    // The turn closes with an end-of-utterance final.
    expect(s.log.at(-1)).toMatchObject({ event: 'final', payload: { endOfUtterance: true } })
  })

  it('ends sooner after end punctuation, and soonest for a question', () => {
    const statement = setup()
    statement.frames(400, true)
    statement.d.handleFinal(final('That covers the roadmap.'))
    expect(firstAt(statement, 'endOfTurn', statement.at())).toBe(560) // 700 x 0.75 = 525

    const question = setup()
    question.frames(400, true)
    question.d.handleFinal(final('How would you scale it?'))
    expect(firstAt(question, 'endOfTurn', question.at())).toBe(440) // 700 x 0.6 = 420
  })

  it('waits longer after a trailing comma or connective', () => {
    const s = setup()
    s.frames(400, true)
    s.d.handleFinal(final('we tried caching and'))
    expect(firstAt(s, 'endOfTurn', s.at())).toBe(1120) // 700 x 1.6
  })

  it("waits for the provider's final, then ends on the interim text", () => {
    const s = setup()
    s.frames(400, true)
    s.d.handlePartial(partial('tell me about your team'))
    // 700 ms + 600 ms grace for the final text.
    expect(firstAt(s, 'endOfTurn', s.at())).toBe(1320)
    const closing = s.log.at(-1)!
    expect(closing).toMatchObject({
      event: 'final',
      payload: { text: 'tell me about your team', endOfUtterance: true }
    })
  })

  it("drops the provider's late final for a turn that ended on its interim text", () => {
    const s = setup()
    s.frames(400, true)
    s.d.handlePartial(partial('tell me about your team', 0, 400))
    firstAt(s, 'endOfTurn', s.at())
    const count = s.log.length
    s.d.handleFinal(final('Tell me about your team.', 0, 400, true))
    expect(s.log.length).toBe(count)
    // New speech after the end is a new turn.
    s.frames(200, true)
    s.d.handlePartial(partial('and your role', s.at() - 150))
    expect(s.types().filter((t) => t === 'startOfTurn')).toHaveLength(2)
  })

  it('scales with the turn sensitivity setting', () => {
    expect(turnTimings(0.5)).toEqual(TURN_DETECTOR_DEFAULTS)
    expect(turnTimings(0).endMs).toBe(1120)
    expect(turnTimings(1).eagerMs).toBe(175)
    const quick = setup(turnTimings(1))
    quick.frames(400, true)
    quick.d.handleFinal(final('ok so the plan'))
    expect(firstAt(quick, 'endOfTurn', quick.at())).toBe(360) // 350 x 1.0
  })
})

describe('TurnDetector resumed', () => {
  it('resumes when new words arrive after an eager end', () => {
    const s = setup()
    s.frames(400, true)
    s.d.handleFinal(final('we have ten million users'))
    firstAt(s, 'eagerEndOfTurn', s.at())
    s.d.handlePartial(partial('and writes are the bottleneck'))
    expect(s.types()).toEqual(['startOfTurn', 'eagerEndOfTurn', 'turnResumed'])
  })

  it('a final that only re-punctuates the same words is not a resume', () => {
    const s = setup()
    s.frames(400, true)
    s.d.handlePartial(partial('how are you'))
    firstAt(s, 'eagerEndOfTurn', s.at())
    s.d.handleFinal(final('How are you?'))
    expect(s.types()).toEqual(['startOfTurn', 'eagerEndOfTurn'])
  })

  it('resumes when the voice comes back for 120 ms, not for a click', () => {
    const s = setup()
    s.frames(400, true)
    s.d.handleFinal(final('so the first thing'))
    firstAt(s, 'eagerEndOfTurn', s.at())
    s.frames(40, true) // a click
    s.frames(40, false)
    expect(s.types()).not.toContain('turnResumed')
    s.frames(120, true)
    expect(s.types().at(-1)).toBe('turnResumed')
  })

  it('ends a resumed turn once, with all of its words', () => {
    const s = setup()
    s.frames(400, true)
    s.d.handleFinal(final('we have ten million users'))
    firstAt(s, 'eagerEndOfTurn', s.at())
    s.frames(400, true)
    s.d.handleFinal(final('how would you scale it?'))
    firstAt(s, 'endOfTurn', s.at())
    const ends = s.log.filter((l) => l.event === 'endOfTurn')
    expect(ends).toHaveLength(1)
    expect((ends[0]!.payload as SttEvents['endOfTurn']).transcript).toBe(
      'we have ten million users how would you scale it?'
    )
  })
})

describe('turn heuristics', () => {
  it('recognises question shapes', () => {
    expect(isQuestionShaped('How would you scale it?')).toBe(true)
    expect(isQuestionShaped('So, can you walk me through it.')).toBe(true)
    expect(isQuestionShaped('We shipped it last week, right?')).toBe(true)
    expect(isQuestionShaped('Aapne yeh kaise kiya.')).toBe(true) // Hinglish: ends in a statement
    expect(isQuestionShaped('Kya aap batayenge')).toBe(true)
    expect(isQuestionShaped('We shipped it last week.')).toBe(false)
  })

  it('scales the silence by how finished the text looks', () => {
    expect(silenceFactor('How would you scale it?', false)).toBe(FACTOR.question)
    expect(silenceFactor('We shipped it.', false)).toBe(FACTOR.complete)
    expect(silenceFactor('we shipped it', true)).toBe(FACTOR.complete) // provider end of utterance
    expect(silenceFactor('we shipped it', false)).toBe(1)
    expect(silenceFactor('we shipped it and', false)).toBe(FACTOR.incomplete)
    expect(silenceFactor('first,', false)).toBe(FACTOR.incomplete)
    expect(silenceFactor('we shipped it and', true)).toBe(1.2)
  })
})
