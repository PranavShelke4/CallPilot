import { describe, expect, it, vi } from 'vitest'
import type { AssistEvent } from '@shared/assist'
import type { TranscriptSegment } from '@shared/transcript'
import { LlmError, type ChatMsg } from '../llm/types'
import { AssistController, stepLength, type AssistDeps } from './controller'

const NOW = 1_000_000

function segment(speaker: 'them' | 'me', text: string, endMsAgo: number): TranscriptSegment {
  const end = NOW - endMsAgo
  return { id: `${speaker}${endMsAgo}`, speaker, text, start: end - 1000, end, isFinal: true }
}

type Req = { system: string; messages: ChatMsg[]; maxTokens: number }

/** A controllable fake LLM: each stream yields scripted chunks or waits for release. */
function setup(script: (req: Req, call: number) => AsyncIterable<string>) {
  const events: AssistEvent[] = []
  const requests: Req[] = []
  const busy: boolean[] = []
  let transcript: TranscriptSegment[] = [
    segment('them', 'This was two minutes ago.', 120_000),
    segment('them', 'Thanks for joining.', 50_000),
    segment('me', 'Happy to be here.', 40_000),
    segment('them', 'How would you design a rate limiter?', 30_000),
    segment('me', 'Let me think.', 20_000),
    segment('them', 'Take your time.', 10_000)
  ]
  let ids = 0
  const deps: AssistDeps = {
    stream: (req) => {
      requests.push(req)
      return script(req, requests.length - 1)
    },
    cancel: vi.fn(),
    transcript: () => transcript,
    settings: () => ({
      mode: 'interview',
      answer: { format: 'bullets', length: 'medium', tone: 'professional' },
      language: 'en'
    }),
    emit: (e) => events.push(e),
    onBusyChange: (b) => busy.push(b),
    now: () => NOW,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`
  }
  const controller = new AssistController(deps)
  return {
    controller,
    deps,
    events,
    requests,
    busy,
    setTranscript: (t: TranscriptSegment[]) => (transcript = t)
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

async function* chunks(...parts: string[]) {
  for (const p of parts) yield p
}

describe('AssistController', () => {
  it('answers from the last 60 s and the detected question, streaming events', async () => {
    const t = setup(() => chunks('- Use a ', 'token bucket'))
    const id = t.controller.run()
    await settle()

    expect(t.events.map((e) => e.type + ('state' in e ? `:${e.state}` : ''))).toEqual([
      'started',
      'state:streaming',
      'delta',
      'delta',
      'state:done'
    ])
    const started = t.events[0] as Extract<AssistEvent, { type: 'started' }>
    expect(started.entry).toMatchObject({
      id,
      question: 'How would you design a rate limiter?',
      state: 'thinking',
      source: 'assist',
      length: 'medium'
    })

    const message = t.requests[0]!.messages[0]!.content
    expect(message).toContain('Them: Thanks for joining.')
    expect(message).not.toContain('two minutes ago') // outside the 60 s window
    expect(message).toContain('<question>\nHow would you design a rate limiter?\n</question>')
    expect(t.requests[0]!.system).toContain('a job interview')
    expect(t.requests[0]!.maxTokens).toBe(900)

    expect(t.controller.history()[0]).toMatchObject({ text: '- Use a token bucket', state: 'done' })
    expect(t.busy).toEqual([true, false])
  })

  it('uses a typed question instead of the detected one', async () => {
    const t = setup(() => chunks('ok'))
    t.controller.run({ question: '  What should I ask them about the team?  ' })
    await settle()
    expect(t.controller.history()[0]).toMatchObject({
      question: 'What should I ask them about the team?',
      source: 'ask'
    })
  })

  it('regenerates from the same snapshot, even after the conversation moved on', async () => {
    const t = setup(() => chunks('answer'))
    const id = t.controller.run()
    await settle()
    t.setTranscript([segment('them', 'A completely new topic?', 1000)])

    const again = t.controller.regenerate(id)
    await settle()
    expect(again).not.toBe(id)
    expect(t.requests[1]!.messages).toEqual(t.requests[0]!.messages)
    expect(t.controller.history().map((e) => e.source)).toEqual(['assist', 'regenerate'])
  })

  it('Shorter / Longer step the length and stop at the ends', async () => {
    const t = setup(() => chunks('x'))
    const id = t.controller.run()
    await settle()

    const shorter = t.controller.regenerate(id, 'shorter')!
    await settle()
    expect(t.controller.history()[1]).toMatchObject({ length: 'short', source: 'shorter' })
    expect(t.requests[1]!.system).toContain('Short: about 60 words or fewer')
    expect(t.controller.regenerate(shorter, 'shorter')).toBeNull()

    t.controller.regenerate(id, 'longer')
    await settle()
    expect(t.controller.history()[2]).toMatchObject({ length: 'long', source: 'longer' })
    expect(stepLength('long', 'longer')).toBeNull()
  })

  it('a cancelled answer keeps its partial text', async () => {
    let release: () => void = () => {}
    const t = setup(async function* () {
      yield 'Partial '
      await new Promise<void>((r) => (release = r))
      throw new LlmError('aborted', 'Request cancelled')
    })
    t.controller.run()
    await settle()
    t.controller.stop()
    expect(t.deps.cancel).toHaveBeenCalled()
    release()
    await settle()
    expect(t.controller.history()[0]).toMatchObject({ text: 'Partial ', state: 'cancelled' })
    expect(t.busy).toEqual([true, false])
  })

  it('reports errors on the entry', async () => {
    // eslint-disable-next-line require-yield -- fails before producing anything
    const t = setup(async function* () {
      throw new LlmError('auth', 'Add your Anthropic API key in Settings > API keys.')
    })
    t.controller.run()
    await settle()
    expect(t.controller.history()[0]).toMatchObject({
      state: 'error',
      error: 'Add your Anthropic API key in Settings > API keys.'
    })
  })

  it('stays busy until the last running answer ends', async () => {
    const releases: (() => void)[] = []
    const t = setup(async function* () {
      await new Promise<void>((r) => releases.push(r))
      yield 'done'
    })
    t.controller.run()
    t.controller.run()
    releases[0]!()
    await settle()
    expect(t.busy).toEqual([true])
    releases[1]!()
    await settle()
    expect(t.busy).toEqual([true, false])
  })

  it('reset cancels and clears the history', async () => {
    const t = setup(() => chunks('x'))
    const id = t.controller.run()
    await settle()
    t.controller.reset()
    expect(t.controller.history()).toEqual([])
    expect(t.events.at(-1)).toEqual({ type: 'reset' })
    expect(() => t.controller.regenerate(id)).toThrow('no longer in the history')
  })

  it('prefers the question detector’s question when there is one', async () => {
    const t = setup(() => chunks('ok'))
    t.deps.detectedQuestion = () => 'What is your caching strategy?'
    t.controller.run()
    await settle()
    expect(t.controller.history()[0]).toMatchObject({
      question: 'What is your caching strategy?',
      source: 'assist'
    })
    expect(t.requests[0]!.messages[0]!.content).toContain(
      '<question>\nWhat is your caching strategy?\n</question>'
    )
  })

  it('records where a given question came from', async () => {
    const t = setup(() => chunks('ok'))
    t.controller.run({ question: 'Why Go?', source: 'auto' })
    t.controller.run({ question: 'Why Rust?', source: 'detected' })
    await settle()
    expect(t.controller.history().map((e) => e.source)).toEqual(['auto', 'detected'])
  })
})
