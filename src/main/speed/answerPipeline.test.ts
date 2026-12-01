/**
 * The speed pipeline replaying scripted turn-event sequences against a recording sink, with
 * the real heuristic classifier and edit distance.
 */
import { describe, expect, it } from 'vitest'
import type { LlmLane } from '@shared/llmModels'
import type { TurnEvent } from '@shared/transcript'
import {
  AnswerPipeline,
  instantClassifier,
  type AnswerSink,
  type BankHit,
  type PipelineSettings
} from './answerPipeline'
import { normalizedEditDistance } from './editDistance'

interface Answer {
  id: string
  question: string
  lane: LlmLane | 'bank'
  kind: 'draft' | 'answer' | 'deep' | 'bank'
  parentId?: string | undefined
  live: boolean
  onScreen: boolean
}

/** A sink that records what the pipeline did. */
function recorder() {
  const answers: Answer[] = []
  const log: string[] = []
  const chips: string[] = []
  let n = 0
  const find = (id: string) => answers.find((a) => a.id === id)!
  const sink: AnswerSink = {
    showBank: (question) => {
      const id = `a${++n}`
      answers.push({ id, question, lane: 'bank', kind: 'bank', live: false, onScreen: true })
      log.push(`bank ${id}`)
      return id
    },
    startAnswer: ({ question, lane, kind, parentId }) => {
      const id = `a${++n}`
      answers.push({ id, question, lane, kind, parentId, live: true, onScreen: true })
      log.push(`start ${id} ${lane} ${kind}${parentId ? ` under ${parentId}` : ''}`)
      return id
    },
    promote: (id, question) => {
      Object.assign(find(id), { kind: 'answer', question })
      log.push(`promote ${id}`)
    },
    discard: (id) => {
      Object.assign(find(id), { live: false, onScreen: false })
      log.push(`discard ${id}`)
    },
    abort: (id) => {
      find(id).live = false
      log.push(`abort ${id}`)
    },
    isLive: (id) => find(id)?.live ?? false,
    offerQuestion: (question) => {
      chips.push(question)
      log.push('chip')
    }
  }
  /** Live streams per lane: the "at most one per lane" guarantee. */
  const liveLanes = () => {
    const count: Record<string, number> = {}
    for (const a of answers) if (a.live) count[a.lane] = (count[a.lane] ?? 0) + 1
    return count
  }
  return { sink, answers, log, chips, liveLanes }
}

function setup(
  options: {
    settings?: Partial<PipelineSettings>
    bank?: Record<string, BankHit>
    allowAuto?: () => boolean
  } = {}
) {
  const rec = recorder()
  const timings: Record<string, object[]> = {}
  let clock = 1000
  const settings: PipelineSettings = {
    autoAnswer: true,
    bankThreshold: 0.86,
    expert: false,
    ...options.settings
  }
  const pipeline = new AnswerPipeline({
    sink: rec.sink,
    bank: {
      // An async bank, like the embedding lookup.
      match: async (q) => {
        await Promise.resolve()
        for (const [key, hit] of Object.entries(options.bank ?? {})) {
          if (normalizedEditDistance(key, q) < 0.2) return hit
        }
        return null
      }
    },
    classify: instantClassifier(() => ({ language: 'en', ignoreSmallTalk: true })),
    isCoding: (q) => /\b(implement|write a function|design (a|an))\b/i.test(q),
    settings: () => settings,
    timing: (id, values) => (timings[id] ??= []).push(values),
    ...(options.allowAuto ? { allowAuto: options.allowAuto } : {}),
    now: () => (clock += 5)
  })
  /** Replays events in order, waiting for the pipeline after each. */
  const play = async (...events: TurnEvent[]) => {
    for (const event of events) {
      pipeline.handle(event)
      await pipeline.idle()
    }
  }
  return { ...rec, pipeline, play, settings, timings }
}

const them = 'them' as const
const eager = (turnIndex: number, text: string, speechEndAt = 0): TurnEvent => ({
  type: 'eager',
  speaker: them,
  turnIndex,
  text,
  speechEndAt
})
const resumed = (turnIndex: number): TurnEvent => ({ type: 'resumed', speaker: them, turnIndex })
const end = (turnIndex: number, text: string, speechEndAt = 0, eotReceivedAt = 1): TurnEvent => ({
  type: 'end',
  speaker: them,
  turnIndex,
  text,
  start: 0,
  end: 0,
  speechEndAt,
  eotReceivedAt
})

describe('eager → end', () => {
  it('drafts on the eager end and promotes the draft when the final question matches', async () => {
    const t = setup()
    await t.play(eager(0, 'How would you scale the payments service'))
    expect(t.log).toEqual(['start a1 fast draft'])
    await t.play(end(0, 'How would you scale the payments service?'))
    expect(t.log).toEqual(['start a1 fast draft', 'promote a1']) // no restart
    expect(t.answers[0]).toMatchObject({ kind: 'answer', live: true, onScreen: true })
  })

  it('restarts when the final question differs (edit distance ≥ 0.15)', async () => {
    const t = setup()
    await t.play(
      eager(0, 'How would you scale it'),
      end(0, 'How would you scale it for ten million users across three regions?')
    )
    expect(t.log).toEqual(['start a1 fast draft', 'discard a1', 'start a2 fast answer'])
    expect(t.answers.find((a) => a.id === 'a1')!.onScreen).toBe(false)
  })

  it('ignores an eager end that is not a question', async () => {
    const t = setup()
    await t.play(eager(0, 'We moved to Kafka last year.'), end(0, 'We moved to Kafka last year.'))
    expect(t.log).toEqual([])
  })

  it('answers from the bank at once when it matches, and keeps it at the end', async () => {
    const hit = {
      question: 'Tell me about yourself',
      answer: 'I am a backend engineer…',
      score: 0.93
    }
    const t = setup({ bank: { 'Tell me about yourself': hit } })
    await t.play(eager(0, 'So, tell me about yourself'))
    expect(t.log).toEqual(['bank a1'])
    await t.play(end(0, 'So, tell me about yourself.'))
    expect(t.log).toEqual(['bank a1']) // no stream at all
  })

  it('a bank match below the threshold drafts instead', async () => {
    const hit = { question: 'Tell me about yourself', answer: '…', score: 0.7 }
    const t = setup({ bank: { 'Tell me about yourself': hit } })
    await t.play(eager(0, 'Tell me about yourself'))
    expect(t.log).toEqual(['start a1 fast draft'])
  })
})

describe('eager → resumed → eager → end', () => {
  it('drops the first draft, drafts again, and promotes the second', async () => {
    const t = setup()
    await t.play(eager(0, 'What is your experience with Kafka'))
    await t.play(resumed(0))
    expect(t.log).toEqual(['start a1 fast draft', 'discard a1'])
    await t.play(
      eager(0, 'What is your experience with Kafka in a high-throughput payments system')
    )
    await t.play(end(0, 'What is your experience with Kafka in a high-throughput payments system?'))
    expect(t.log).toEqual([
      'start a1 fast draft',
      'discard a1',
      'start a2 fast draft',
      'promote a2'
    ])
  })

  it('keeps the previous turn’s answer visible when a draft is dropped', async () => {
    const t = setup()
    await t.play(eager(0, 'How do you handle retries?'), end(0, 'How do you handle retries?'))
    await t.play(eager(2, 'And what about idempotency'), resumed(2))
    const previous = t.answers.find((a) => a.id === 'a1')!
    expect(previous.onScreen).toBe(true)
    expect(t.answers.find((a) => a.id === 'a2')!.onScreen).toBe(false)
  })

  it('a resume that arrives while the bank lookup is pending still drops the draft', async () => {
    const t = setup()
    // No await between: resumed is queued behind the eager step's bank lookup.
    t.pipeline.handle(eager(0, 'Why do you want to join us'))
    t.pipeline.handle(resumed(0))
    await t.pipeline.idle()
    expect(t.log).toEqual(['start a1 fast draft', 'discard a1'])
    expect(t.liveLanes()).toEqual({})
  })

  it('a bank answer shown on the eager end goes if Them keeps talking', async () => {
    const hit = { question: 'Why do you want to join us', answer: '…', score: 0.9 }
    const t = setup({ bank: { 'Why do you want to join us': hit } })
    await t.play(eager(0, 'Why do you want to join us'), resumed(0))
    expect(t.log).toEqual(['bank a1', 'discard a1'])
  })
})

describe('end without eager', () => {
  it('checks the bank, then starts a fast-lane answer', async () => {
    const t = setup()
    await t.play(end(0, 'Walk me through your last project.'))
    expect(t.log).toEqual(['start a1 fast answer'])
  })

  it('uses the bank when it matches', async () => {
    const hit = { question: 'What are your salary expectations', answer: '…', score: 0.95 }
    const t = setup({ bank: { 'What are your salary expectations': hit } })
    await t.play(end(0, 'What are your salary expectations?'))
    expect(t.log).toEqual(['bank a1'])
  })

  it('coding questions also get a quality-lane Deeper answer under the first one', async () => {
    const t = setup()
    await t.play(end(0, 'Can you implement an LRU cache?'))
    expect(t.log).toEqual(['start a1 fast answer', 'start a2 quality deep under a1'])
  })

  it('a promoted draft gets its Deeper answer too', async () => {
    const t = setup()
    await t.play(
      eager(0, 'How would you design a rate limiter'),
      end(0, 'How would you design a rate limiter?')
    )
    expect(t.log).toEqual(['start a1 fast draft', 'promote a1', 'start a2 quality deep under a1'])
  })

  it('depth Expert gives every question a Deeper answer', async () => {
    const t = setup({ settings: { expert: true } })
    await t.play(end(0, 'Why did you leave your last job?'))
    expect(t.log).toEqual(['start a1 fast answer', 'start a2 quality deep under a1'])
  })

  it('with Auto Answer off, only offers an "Answer this" chip', async () => {
    const t = setup({ settings: { autoAnswer: false } })
    await t.play(eager(0, 'What is your notice period'), end(0, 'What is your notice period?'))
    expect(t.log).toEqual(['chip'])
    expect(t.chips).toEqual(['What is your notice period?'])
  })

  it('ignores Me’s turns', async () => {
    const t = setup()
    t.pipeline.handle({ ...end(1, 'Can I ask a question?'), speaker: 'me' })
    await t.pipeline.idle()
    expect(t.log).toEqual([])
  })
})

describe('back-to-back questions', () => {
  it('a new question cancels the old one’s streams; their text stays on screen', async () => {
    const t = setup()
    await t.play(end(0, 'Can you implement a trie?')) // a1 fast, a2 quality deep
    await t.play(eager(2, 'And how would you test it'))
    expect(t.log).toEqual([
      'start a1 fast answer',
      'start a2 quality deep under a1',
      'abort a1',
      'abort a2',
      'start a3 fast draft'
    ])
    expect(t.answers.filter((a) => a.onScreen).map((a) => a.id)).toEqual(['a1', 'a2', 'a3'])
  })

  it('never runs more than one live stream per lane', async () => {
    const t = setup({ settings: { expert: true } })
    const questions = [
      'How do you prioritise work?',
      'What is eventual consistency?',
      'Can you implement a queue with two stacks?',
      'Why this company?'
    ]
    for (const [i, q] of questions.entries()) {
      await t.play(eager(i * 2, q.replace('?', '')))
      for (const count of Object.values(t.liveLanes())) expect(count).toBeLessThanOrEqual(1)
      await t.play(end(i * 2, q))
      for (const count of Object.values(t.liveLanes())) expect(count).toBeLessThanOrEqual(1)
    }
    expect(t.liveLanes()).toEqual({ fast: 1, quality: 1 })
  })

  it('remembers handled questions for the question detector', async () => {
    const t = setup()
    await t.play(end(0, 'How do you handle on-call?'))
    expect(t.pipeline.handledQuestion('How do you handle on call')).toBe(true)
    expect(t.pipeline.handledQuestion('What is your favourite database?')).toBe(false)
  })
})

describe('latency_json timings', () => {
  it('a draft gets eager_eot and a tentative speech end, then the final turn timings', async () => {
    const t = setup()
    await t.play(eager(0, 'How would you scale the payments service', 900))
    await t.play(end(0, 'How would you scale the payments service?', 880, 1400))
    const [atEager, atEnd] = t.timings['a1']! as { eager_eot: number }[]
    expect(atEager).toMatchObject({ speech_end: 900, bank_ms: expect.any(Number) })
    expect(atEager!.eager_eot).toBeGreaterThan(0)
    expect(atEnd).toEqual({ speech_end: 880, eot: 1400, eager_eot: atEager!.eager_eot })
  })

  it('an answer without an eager signal gets the end of turn and its bank lookup time', async () => {
    const t = setup()
    await t.play(end(0, 'Walk me through your last project.', 500, 800))
    expect(t.timings['a1']).toEqual([
      { speech_end: 500, eot: 800, eager_eot: null, bank_ms: expect.any(Number) }
    ])
  })

  it('a Deeper answer shares its turn timings', async () => {
    const t = setup()
    await t.play(end(0, 'Can you implement an LRU cache?', 500, 800))
    expect(t.timings['a2']).toEqual([{ speech_end: 500, eot: 800, eager_eot: null }])
  })
})

describe('normalizedEditDistance', () => {
  it('ignores case and punctuation; scales by length', () => {
    expect(normalizedEditDistance('How are you?', 'how are you')).toBe(0)
    expect(normalizedEditDistance('abc', 'abd')).toBeCloseTo(1 / 3)
    expect(normalizedEditDistance('', '')).toBe(0)
    expect(
      normalizedEditDistance('How would you scale it', 'How would you scale it for millions?')
    ).toBeGreaterThan(0.15)
  })
})

describe('Auto Answer rate limit and detected questions', () => {
  it('one slot per turn: a promoted draft does not ask again', async () => {
    let calls = 0
    const t = setup({ allowAuto: () => ++calls === 1 })
    await t.play(
      eager(0, 'How would you scale the payments service'),
      end(0, 'How would you scale the payments service?')
    )
    expect(t.log).toEqual(['start a1 fast draft', 'promote a1'])
    expect(calls).toBe(1)
  })

  it('rate-limited: no draft, and the question stays as a chip', async () => {
    const t = setup({ allowAuto: () => false })
    await t.play(eager(0, 'How would you shard it'), end(0, 'How would you shard it?'))
    expect(t.log).toEqual(['chip'])
    expect(t.chips).toEqual(['How would you shard it?'])
  })

  it('answers a question only the detector found, through the same pipeline', async () => {
    const t = setup()
    expect(await t.pipeline.answerDetected('How did you approach the rewrite?', 'technical')).toBe(
      true
    )
    expect(t.log).toEqual(['start a1 fast answer'])
    // Coding questions also get a Deeper answer on the quality lane.
    await t.pipeline.answerDetected('Implement an LRU cache.', 'coding')
    expect(t.log.slice(-2)).toEqual(['start a2 fast answer', 'start a3 quality deep under a2'])
    expect(t.pipeline.handledQuestion('How did you approach the rewrite?')).toBe(true)
  })

  it('does not answer a detected question with Auto Answer off or when rate-limited', async () => {
    const off = setup({ settings: { autoAnswer: false } })
    expect(await off.pipeline.answerDetected('Why Go?')).toBe(false)
    const limited = setup({ allowAuto: () => false })
    expect(await limited.pipeline.answerDetected('Why Go?')).toBe(false)
    expect([...off.log, ...limited.log]).toEqual([])
  })
})
