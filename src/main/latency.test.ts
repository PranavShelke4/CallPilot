import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ createLogger: () => ({ debug: vi.fn() }) }))

const {
  answerTimings,
  between,
  clearMarks,
  latencySummary,
  mark,
  setClock,
  allMarks,
  MAX_MARKS,
  recentLatencies
} = await import('./latency')

let t = 0
beforeEach(() => {
  clearMarks()
  t = 0
  setClock(() => t)
})

/** One question -> answer at the given times (ms). */
function run(answerId: string, final: number, detected: number, started: number, token: number) {
  t = final
  mark('question_final', 's1')
  t = detected
  mark('question_detected', 's1')
  t = started
  mark('answer_started', 's1', answerId)
  t = token
  mark('first_token', 's1', answerId)
  mark('answer_done', 's1', answerId)
}

describe('latency marks', () => {
  it('links question marks to the answer that follows', () => {
    run('a1', 1000, 1850, 1860, 2500)
    expect(answerTimings('a1')).toEqual({
      question_final: 1000,
      question_detected: 1850,
      answer_started: 1860,
      first_token: 2500,
      answer_done: 2500
    })
    expect(between('a1', 'question_final', 'first_token')).toBe(1500)
    expect(between('a1', 'answer_started', 'first_token')).toBe(640)
  })

  it('keeps the first time of each step', () => {
    t = 10
    mark('answer_started', 's1', 'a')
    t = 20
    mark('first_token', 's1', 'a')
    t = 30
    mark('first_token', 's1', 'a')
    expect(between('a', 'answer_started', 'first_token')).toBe(10)
  })

  it("doesn't link an answer to question marks from another session", () => {
    mark('question_final', 's1')
    t = 500
    mark('answer_started', 's2', 'typed')
    expect(answerTimings('typed')).toEqual({ answer_started: 500 })
  })

  it('summarises p50 and p95', () => {
    for (let i = 0; i < 10; i++) {
      const base = i * 10_000
      run(`a${i}`, base, base + 800, base + 810, base + 1000 + i * 100)
    }
    const s = latencySummary()['question_final → first_token']
    expect(s?.count).toBe(10)
    expect(s?.p50).toBe(1450)
    expect(s?.p95).toBeCloseTo(1855, 0)
  })

  it('keeps memory bounded', () => {
    for (let i = 0; i < MAX_MARKS + 10; i++) mark('question_final', 's1')
    expect(allMarks().length).toBeLessThanOrEqual(MAX_MARKS)
  })

  it('uses performance.now() by default', async () => {
    vi.resetModules()
    const fresh = await import('./latency')
    const before = performance.now()
    const m = fresh.mark('question_final', 's')
    expect(m.t).toBeGreaterThanOrEqual(before)
    expect(m.t).toBeLessThanOrEqual(performance.now())
  })
})

describe('recentLatencies', () => {
  it('reports question end (or request) to first token, oldest first, up to the limit', () => {
    run('a1', 1000, 1850, 1860, 2500)
    run('a2', 5000, 5400, 5410, 5900)
    // A manual answer long after the last question: measured from the request.
    t = 60_000
    mark('answer_started', 's1', 'a3')
    t = 60_700
    mark('first_token', 's1', 'a3')
    expect(recentLatencies()).toEqual([
      { answerId: 'a1', totalMs: 1500, providerMs: 640 },
      { answerId: 'a2', totalMs: 900, providerMs: 490 },
      { answerId: 'a3', totalMs: 700, providerMs: 700 }
    ])
    expect(recentLatencies(1).map((r) => r.answerId)).toEqual(['a3'])
  })

  it('skips answers without a first token', () => {
    t = 10
    mark('answer_started', 's1', 'x')
    expect(recentLatencies()).toEqual([])
  })
})
