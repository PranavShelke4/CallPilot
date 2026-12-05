import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PracticeMode, PracticeState } from '@shared/practice'
import { PracticeEngine } from './engine'
import { CLOSING_LINE, type InterviewContext } from './interviewer'

const context = (mode: PracticeMode): InterviewContext => ({
  mode,
  company: 'Stripe',
  role: 'Engineer',
  round: '',
  interviewers: [],
  jd: null,
  jdText: '',
  resume: ''
})

function setup(mode: PracticeMode = 'behavioral', questions = 2) {
  let clock = 1_000
  let n = 0
  const replies: string[] = []
  const requests: { allowed: string }[] = []
  const complete = vi.fn(async (req: { messages: { content: string }[] }) => {
    const text = req.messages[0]!.content
    requests.push({ allowed: text.slice(text.lastIndexOf('\n\n') + 2) })
    const reply = replies.shift()
    if (!reply) throw new Error('model down')
    return reply
  })
  const states: PracticeState[] = []
  const lines: { text: string; start: number; end: number }[] = []
  const finished = vi.fn()
  const engine = new PracticeEngine(
    {
      complete,
      addInterviewerLine: (text, start, end) => lines.push({ text, start, end }),
      publish: (s) => states.push(s),
      finished,
      now: () => clock,
      newId: () => `id${++n}`
    },
    context(mode),
    { sessionId: 's1', title: 'Stripe · Engineer', questions, liveSuggestions: false }
  )
  const flush = () => vi.advanceTimersByTimeAsync(0)
  const state = () => engine.snapshot
  const tick = (ms: number) => {
    clock += ms
  }
  /** The page says the current line. */
  const speak = (ms = 2_000) => {
    const id = state().current!.id
    const startedAt = clock
    tick(ms)
    engine.spoken(id, startedAt)
  }
  return { engine, replies, requests, complete, states, lines, finished, flush, state, tick, speak }
}

const q = (say: string) => JSON.stringify({ kind: 'question', say })
const f = (say: string) => JSON.stringify({ kind: 'followup', say })

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('PracticeEngine', () => {
  it('asks, listens, follows up once, asks the last question, then closes and finishes', async () => {
    const t = setup('behavioral', 2)
    t.replies.push(q('Hi! Tell me about a conflict.'), f('What did you do?'), q('Why Stripe?'))
    t.engine.begin()
    expect(t.state().status).toBe('thinking')
    await t.flush()
    expect(t.state()).toMatchObject({
      status: 'speaking',
      questionNumber: 1,
      current: { id: 'id1', kind: 'question', text: 'Hi! Tell me about a conflict.' }
    })

    t.speak()
    expect(t.lines).toEqual([{ text: 'Hi! Tell me about a conflict.', start: 1_000, end: 3_000 }])
    expect(t.state().status).toBe('listening')

    // Echo of the question (during the speech) is ignored.
    t.engine.turnEnded('tell me about a conflict', 2_000, 2_900)
    expect(t.state().heard).toBe('')

    t.tick(500)
    t.engine.partialSpeech('At Acme', 3_400, 3_900)
    expect(t.state().heard).toBe('At Acme')
    t.engine.turnEnded('At Acme two teams disagreed.', 3_400, 6_000)
    // Still talking after a pause: the answer isn't over yet.
    await vi.advanceTimersByTimeAsync(2_000)
    t.engine.partialSpeech('I set up', 8_000, 8_500)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(t.state().status).toBe('listening')
    t.engine.turnEnded('I set up a design review.', 8_000, 10_000)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(t.requests[1]!.allowed).toContain('kind "question" or "followup"')
    expect(t.state().lines.at(-2)).toEqual({
      role: 'me',
      text: 'At Acme two teams disagreed. I set up a design review.'
    })
    await t.flush()
    expect(t.state().current).toMatchObject({ kind: 'followup', text: 'What did you do?' })
    expect(t.state().questionNumber).toBe(1)

    // After one follow-up, only a new question is allowed.
    t.speak()
    t.engine.turnEnded('I facilitated it.', 20_000, 22_000)
    t.engine.finishAnswer() // Done answering
    expect(t.requests[2]!.allowed).toContain('Next line: kind "question"')
    await t.flush()
    expect(t.state()).toMatchObject({ questionNumber: 2, current: { text: 'Why Stripe?' } })

    // Last question answered and no follow-up left... behavioral allows one: skip it instead.
    t.speak()
    t.engine.skip()
    expect(t.state().current).toMatchObject({ kind: 'closing', text: CLOSING_LINE })
    expect(t.complete).toHaveBeenCalledTimes(3)
    t.speak()
    expect(t.finished).toHaveBeenCalledOnce()
    expect(t.lines.map((l) => l.text)).toEqual([
      'Hi! Tell me about a conflict.',
      'What did you do?',
      'Why Stripe?',
      CLOSING_LINE
    ])
  })

  it('rapid-fire never follows up', async () => {
    const t = setup('rapid', 1)
    t.replies.push(q('What is a mutex?'))
    t.engine.begin()
    await t.flush()
    t.speak()
    t.engine.turnEnded('A lock.', 5_000, 6_000)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(t.state().current?.kind).toBe('closing')
  })

  it('an answer that starts during the echo but goes on is kept', async () => {
    const t = setup('rapid', 1)
    t.replies.push(q('What is a mutex?'))
    t.engine.begin()
    await t.flush()
    t.speak() // listening from 3_000
    t.engine.turnEnded('mutex a lock for threads', 2_800, 6_000)
    expect(t.state().heard).toBe('mutex a lock for threads')
  })

  it('repeat says the line again without adding it to the transcript', async () => {
    const t = setup()
    t.replies.push(q('Tell me about yourself.'))
    t.engine.begin()
    await t.flush()
    t.speak()
    t.engine.repeat()
    expect(t.state()).toMatchObject({ status: 'speaking', current: { id: 'id2' } })
    t.engine.spoken('id1', 0) // a stale id does nothing
    expect(t.state().status).toBe('speaking')
    t.speak()
    expect(t.lines).toHaveLength(1)
    expect(t.state().status).toBe('listening')
  })

  it('a failed model call can be retried; stop ends everything', async () => {
    const t = setup()
    t.engine.begin()
    await t.flush()
    expect(t.state().status).toBe('error')
    expect(t.state().error).toContain('model down')
    t.replies.push(q('Tell me about yourself.'))
    t.engine.retry()
    await t.flush()
    expect(t.state().status).toBe('speaking')
    t.engine.stop()
    t.speak()
    expect(t.lines).toHaveLength(0)
  })
})
