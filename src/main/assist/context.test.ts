import { describe, expect, it } from 'vitest'
import type { Speaker, TranscriptSegment } from '@shared/transcript'
import { detectQuestion, formatTranscript, recentSegments, sessionTranscript } from './context'
import { alreadySaidPoints, assistQuestion, lastTurns, latestThemTurn } from './context'

let n = 0
const seg = (
  speaker: Speaker,
  text: string,
  endSec: number,
  isFinal = true
): TranscriptSegment => ({
  id: `s${++n}`,
  speaker,
  text,
  start: (endSec - 2) * 1000,
  end: endSec * 1000,
  isFinal
})

describe('recentSegments', () => {
  const segments = [
    seg('them', 'Old intro.', 10),
    seg('me', 'Old reply.', 20),
    seg('them', 'Recent one.', 100),
    seg('me', 'Recent two.', 110),
    seg('them', 'Recent three.', 120),
    seg('me', 'Recent four.', 130),
    seg('them', 'Still talking', 140, false) // partial: included
  ]

  it('keeps segments that ended in the last 60 s', () => {
    const recent = recentSegments(segments, 150_000, 60_000)
    expect(recent.map((s) => s.text)).toEqual([
      'Recent one.',
      'Recent two.',
      'Recent three.',
      'Recent four.',
      'Still talking'
    ])
  })

  it('falls back to the last few segments after a pause', () => {
    const recent = recentSegments(segments, 600_000, 60_000, 3)
    expect(recent.map((s) => s.text)).toEqual(['Recent three.', 'Recent four.', 'Still talking'])
  })

  it('skips empty segments and handles no transcript', () => {
    expect(recentSegments([seg('them', '  ', 100)], 110_000, 60_000)).toEqual([])
    expect(recentSegments([], 0, 60_000)).toEqual([])
  })
})

describe('formatTranscript', () => {
  it('labels Them / Me, one line each', () => {
    expect(formatTranscript([seg('them', ' Hi. ', 1), seg('me', 'Hello.', 2)])).toBe(
      'Them: Hi.\nMe: Hello.'
    )
  })
})

describe('detectQuestion', () => {
  it('finds the latest question from Them', () => {
    expect(
      detectQuestion([
        seg('them', 'What is your notice period?', 1),
        seg('me', 'Two weeks.', 2),
        seg('them', 'Great. How do you handle conflict on a team?', 3)
      ])
    ).toBe('How do you handle conflict on a team?')
  })

  it('keeps what follows the question in the same segment', () => {
    expect(detectQuestion([seg('them', 'Why Go? Just curious.', 1)])).toBe('Why Go? Just curious.')
  })

  it('recognises requests without a question mark', () => {
    expect(detectQuestion([seg('them', 'Okay. Tell me about a project you led.', 1)])).toBe(
      'Tell me about a project you led.'
    )
    expect(detectQuestion([seg('them', 'walk me through your resume', 1)])).toBe(
      'Walk me through your resume' // cleaned: capitalised
    )
  })

  it("ignores the user's own questions", () => {
    expect(detectQuestion([seg('me', 'Can you repeat that?', 1)])).toBeNull()
  })

  it('returns null when nothing looks like a question', () => {
    expect(detectQuestion([seg('them', 'That makes sense. Thanks.', 1)])).toBeNull()
    expect(detectQuestion([])).toBeNull()
  })
})

describe('detectQuestion (Hindi)', () => {
  it('uses the session language', () => {
    expect(detectQuestion([seg('them', 'Apne baare mein thoda batao.', 1)], 'hi')).toBe(
      'Apne baare mein thoda batao.'
    )
  })
})

describe('sessionTranscript', () => {
  it('keeps whole lines, the most recent ones, within the token budget', () => {
    const segments = Array.from({ length: 10 }, (_, i) =>
      seg(i % 2 ? 'me' : 'them', `Line ${i} ${'x'.repeat(30)}`, i)
    )
    const all = sessionTranscript(segments)
    expect(all.split('\n')).toHaveLength(10)
    const capped = sessionTranscript(segments, 25) // ~100 characters
    expect(capped.split('\n').length).toBeLessThan(10)
    expect(capped.endsWith(`Line 9 ${'x'.repeat(30)}`)).toBe(true)
    expect(capped.startsWith('Them:') || capped.startsWith('Me:')).toBe(true)
  })

  it('always keeps the last line, even if it alone is over budget', () => {
    expect(sessionTranscript([seg('them', 'y'.repeat(400), 1)], 10)).toBe(
      `Them: ${'y'.repeat(400)}`
    )
  })
})

describe('last turns and already said', () => {
  const seg = (speaker: 'them' | 'me', text: string, i: number): TranscriptSegment => ({
    id: `s${i}`,
    speaker,
    text,
    start: i * 1000,
    end: i * 1000 + 500,
    isFinal: true
  })
  const talk = [
    seg('them', 'Tell me about your last project.', 1),
    seg('me', 'Sure. I led the Postgres migration at Acme. It took three months end to end.', 2),
    seg('them', 'Interesting.', 3),
    seg('me', 'Yes. We ran dual writes for two weeks before the cutover.', 4),
    seg('them', 'How did you test it?', 5),
    seg('me', 'Mm-hmm.', 6),
    seg('them', 'And the rollback plan?', 7),
    seg('me', 'We kept the old database warm for a week.', 8),
    seg('them', 'What would you change?', 9),
    seg('me', 'I led the Postgres migration at Acme.', 10)
  ]

  it('keeps the last ~6 turns with text', () => {
    expect(lastTurns(talk).map((s) => s.id)).toEqual(['s5', 's6', 's7', 's8', 's9', 's10'])
    expect(lastTurns([...talk, seg('me', '   ', 11)], 2).map((s) => s.id)).toEqual(['s9', 's10'])
  })

  it('collects my points from before those turns, without acknowledgements or repeats', () => {
    expect(alreadySaidPoints(talk)).toEqual([
      'I led the Postgres migration at Acme.',
      'It took three months end to end.',
      'We ran dual writes for two weeks before the cutover.'
    ])
    expect(alreadySaidPoints(talk.slice(0, 5))).toEqual([]) // all within the last 6 turns
  })
})

describe('assistQuestion (Ctrl+Enter)', () => {
  it('uses Them’s latest turn, even after Me started answering', () => {
    const segments = [
      seg('them', 'Why Go?', 1),
      seg('me', 'Mostly speed.', 2),
      seg('them', 'Okay.', 3),
      seg('them', 'And how do you test it?', 4),
      seg('me', 'Well…', 5)
    ]
    expect(latestThemTurn(segments).map((s) => s.text)).toEqual([
      'Okay.',
      'And how do you test it?'
    ])
    expect(assistQuestion(segments, null)).toBe('How do you test it?')
  })

  it('takes the detector’s question when it judged that turn, not an older one', () => {
    const segments = [seg('them', 'how you approached it is what I want to hear', 10)]
    const turnStart = segments[0]!.start
    expect(
      assistQuestion(segments, { question: 'How did you approach it?', detectedAt: turnStart + 1 })
    ).toBe('How did you approach it?')
    expect(assistQuestion(segments, { question: 'Older?', detectedAt: turnStart - 1 })).toBeNull()
  })

  it('is null without a clear question (small talk counts as none)', () => {
    expect(assistQuestion([seg('them', 'That makes sense.', 1)], null)).toBeNull()
    expect(assistQuestion([seg('them', 'Can you hear me?', 1)], null)).toBeNull()
    expect(assistQuestion([seg('me', 'Why Go?', 1)], null)).toBeNull()
  })
})
