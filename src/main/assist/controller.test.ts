import { describe, expect, it, vi } from 'vitest'
import type { AssistEvent } from '@shared/assist'
import type { TranscriptSegment } from '@shared/transcript'
import { LlmError, type ChatMsg } from '../llm/types'
import { ACTION_TEMPLATES, APPROACH_MAX_TOKENS, screenshotTemplate } from '../llm/promptBuilder'
import {
  AssistController,
  DEEPER_INSTRUCTION,
  EXPAND_INSTRUCTION,
  SHORTER_INSTRUCTION,
  stepLength,
  type AssistDeps
} from './controller'

const NOW = 1_000_000

function segment(speaker: 'them' | 'me', text: string, endMsAgo: number): TranscriptSegment {
  const end = NOW - endMsAgo
  return { id: `${speaker}${endMsAgo}`, speaker, text, start: end - 1000, end, isFinal: true }
}

type Req = {
  systemPrefix?: string
  system: string
  messages: ChatMsg[]
  maxTokens: number
  lane?: 'quality' | 'fast'
  signal?: AbortSignal
}

/** A controllable fake LLM: each stream yields scripted chunks or waits for release. */
function setup(script: (req: Req, call: number) => AsyncIterable<string>) {
  const events: AssistEvent[] = []
  const requests: Req[] = []
  const busy: boolean[] = []
  let transcript: TranscriptSegment[] = [
    segment('them', 'This was two minutes ago.', 150_000),
    segment('them', 'Thanks for joining.', 50_000),
    segment('me', 'Happy to be here.', 40_000),
    segment('them', 'How do you handle a difficult stakeholder?', 30_000),
    segment('me', 'Let me think.', 20_000),
    segment('them', 'Take your time.', 10_000)
  ]
  let ids = 0
  const deps: AssistDeps = {
    stream: (req) => {
      // The whole system prompt as sent: the cached session prefix, then the per-request rest.
      requests.push({
        ...req,
        system: `${req.systemPrefix}\n\n${req.system}`
      })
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

describe('AssistController speed pipeline operations', () => {
  /** A stream that waits until aborted (or released). */
  const hanging = (req: Req) =>
    (async function* () {
      yield 'Draft '
      await new Promise<void>((_, reject) => {
        const fail = () => reject(new LlmError('aborted', 'aborted'))
        if (req.signal?.aborted) fail()
        else req.signal?.addEventListener('abort', fail)
      })
    })()

  it('streams drafts on the fast lane and Deeper answers on the quality lane, under the parent', async () => {
    const t = setup((req) => hanging(req))
    const draft = t.controller.answerQuestion({ question: 'Q?', lane: 'fast', kind: 'draft' })
    const deep = t.controller.answerQuestion({
      question: 'Q?',
      lane: 'quality',
      kind: 'deep',
      parentId: draft
    })
    await settle()
    expect(t.requests.map((r) => r.lane)).toEqual(['fast', 'quality'])
    const [first, second] = t.controller.history()
    expect(first).toMatchObject({ id: draft, kind: 'draft', lane: 'fast', question: 'Q?' })
    expect(second).toMatchObject({ id: deep, kind: 'deep', lane: 'quality', parentId: draft })
    expect(t.requests[1]!.maxTokens).toBeGreaterThanOrEqual(2500) // Deeper gets room
    expect(t.controller.isLive(draft)).toBe(true)
    t.controller.abort(draft)
    t.controller.abort(deep)
    await settle()
    expect(t.controller.isLive(draft)).toBe(false)
  })

  it('promotes a draft in place: same stream, kind answer, the final question', async () => {
    const t = setup((req) => hanging(req))
    const id = t.controller.answerQuestion({
      question: 'How would you',
      lane: 'fast',
      kind: 'draft'
    })
    await settle()
    t.controller.promote(id, 'How would you scale it?')
    expect(t.events.at(-1)).toEqual({
      type: 'meta',
      id,
      kind: 'answer',
      question: 'How would you scale it?'
    })
    expect(t.controller.history()[0]).toMatchObject({ kind: 'answer', state: 'streaming' })
    expect(t.requests).toHaveLength(1) // no restart
    t.controller.abort(id)
    await settle()
  })

  it('discards a draft: cancelled, removed from the overlay, nothing after that', async () => {
    const t = setup((req) => hanging(req))
    const id = t.controller.answerQuestion({ question: 'Q?', lane: 'fast', kind: 'draft' })
    await settle()
    t.controller.discard(id)
    await settle()
    const after = t.events.slice(t.events.findIndex((e) => e.type === 'removed'))
    expect(after).toEqual([{ type: 'removed', id }])
    expect(t.controller.history()).toEqual([])
  })

  it('shows a bank answer at once, done, without a stream', () => {
    const t = setup(() => chunks('never'))
    const id = t.controller.showBank('Tell me about yourself?', 'I build payment systems.')
    expect(t.events).toEqual([
      {
        type: 'started',
        entry: expect.objectContaining({
          id,
          kind: 'bank',
          state: 'done',
          text: 'I build payment systems.'
        })
      }
    ])
    expect(t.requests).toEqual([])
  })

  it('answers you start yourself cancel every lane', () => {
    const t = setup(() => chunks('x'))
    t.controller.run({ question: 'Typed?', source: 'ask' })
    expect(t.deps.cancel).toHaveBeenCalledWith()
  })
})

describe('AssistController footer actions', () => {
  /** An answer, finished, with the document search counted. */
  async function answered() {
    const t = setup((_req, call) =>
      call === 0 ? chunks('- Use a token bucket per key.') : chunks(' - Burst limits', ' per tier.')
    )
    const retrieve = vi.fn(async () => [{ source: 'notes.md', text: 'Redis cluster, 3 nodes' }])
    t.deps.retrieve = retrieve
    const id = t.controller.run({
      question: 'How do you handle a difficult stakeholder?',
      source: 'ask'
    })
    await settle()
    return { ...t, id, retrieve }
  }

  it('Expand appends 2–3 more points to the same answer (no new entry, no regenerated top)', async () => {
    const t = await answered()
    const before = t.events.length
    expect(t.controller.regenerate(t.id, 'expand')).toBe(t.id)
    await settle()
    const history = t.controller.history()
    expect(history).toHaveLength(1)
    expect(history[0]!.text).toBe('- Use a token bucket per key.\n\n- Burst limits per tier.')
    expect(history[0]!.state).toBe('done')
    // Only state and delta events for the same answer: nothing "started".
    const later = t.events.slice(before)
    expect(later.some((e) => e.type === 'started')).toBe(false)
    expect(later.filter((e) => e.type === 'delta').map((e) => 'text' in e && e.text)).toEqual([
      '\n\n- Burst limits',
      ' per tier.'
    ])
    // The answer so far, then the instruction to continue it.
    const req = t.requests[1]!
    expect(req.messages.slice(-2)).toEqual([
      { role: 'assistant', content: '- Use a token bucket per key.' },
      { role: 'user', content: EXPAND_INSTRUCTION }
    ])
    expect(req.maxTokens).toBe(450)
  })

  it('Expand, Deeper and Shorter reuse the cached prefix and the answer’s documents', async () => {
    const t = await answered()
    t.controller.regenerate(t.id, 'expand')
    await settle()
    t.controller.regenerate(t.id, 'deeper')
    await settle()
    t.controller.regenerate(t.id, 'shorter')
    await settle()
    const [first, expand, deeper, shorter] = t.requests
    for (const req of [expand, deeper, shorter]) {
      expect(req!.systemPrefix).toBe(first!.systemPrefix) // byte-identical: read from the cache
    }
    // Expand and Shorter send the same per-request system text too; only messages differ.
    expect(expand!.system).toBe(first!.system)
    expect(shorter!.system).toBe(first!.system)
    expect(t.retrieve).toHaveBeenCalledTimes(1) // no new search: they stream at once
  })

  it('Deeper streams on the quality lane under the answer, with senior-level depth', async () => {
    const t = await answered()
    const deep = t.controller.regenerate(t.id, 'deeper')!
    await settle()
    const child = t.controller.history().find((e) => e.id === deep)!
    expect(child).toMatchObject({ kind: 'deep', lane: 'quality', parentId: t.id, source: 'deeper' })
    expect(t.requests[1]!.lane).toBe('quality')
    expect(t.requests[1]!.system).toContain(DEEPER_INSTRUCTION)
    expect(DEEPER_INSTRUCTION).toMatch(/senior-level depth/)
    expect(DEEPER_INSTRUCTION).toMatch(/trade-offs/)
    expect(DEEPER_INSTRUCTION).toMatch(/numbers/)
    expect(DEEPER_INSTRUCTION).toMatch(/edge cases/)
  })

  it('Shorter rewrites the answer as one sentence + 2 bullets, on the fast lane', async () => {
    const t = await answered()
    const id = t.controller.regenerate(t.id, 'shorter')!
    await settle()
    expect(id).not.toBe(t.id)
    expect(t.controller.history()[1]).toMatchObject({
      source: 'shorter',
      length: 'short',
      lane: 'fast'
    })
    const req = t.requests[1]!
    expect(req.lane).toBe('fast')
    expect(req.messages.slice(-2)).toEqual([
      { role: 'assistant', content: '- Use a token bucket per key.' },
      { role: 'user', content: SHORTER_INSTRUCTION }
    ])
    expect(SHORTER_INSTRUCTION).toMatch(/one sentence followed by exactly 2 bullets/)
  })

  it('waits for a streaming answer before Expand / Shorter', async () => {
    const t = setup(() =>
      (async function* () {
        yield 'start'
        await new Promise(() => {})
      })()
    )
    const id = t.controller.run({ question: 'Q?', source: 'ask' })
    await settle()
    expect(() => t.controller.regenerate(id, 'expand')).toThrow(/finish first/)
    expect(() => t.controller.regenerate(id, 'shorter')).toThrow(/finish first/)
    expect(() => t.controller.regenerate(id, 'deeper')).toThrow(/finish first/) // same lane
  })
})

describe('AssistController', () => {
  it('answers the last 60 s and its question when the latest Them turn has none, streaming events', async () => {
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
      question: 'How do you handle a difficult stakeholder?',
      state: 'thinking',
      source: 'assist',
      length: 'medium'
    })

    const message = t.requests[0]!.messages[0]!.content
    expect(message).toContain('Them: Thanks for joining.')
    expect(message).not.toContain('two minutes ago') // older than 60 s
    expect(message).toContain('<question>\nHow do you handle a difficult stakeholder?\n</question>')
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

  it('Longer steps the length and stops at the end', async () => {
    const t = setup(() => chunks('x'))
    const id = t.controller.run()
    await settle()
    t.controller.regenerate(id, 'longer')
    await settle()
    expect(t.controller.history()[1]).toMatchObject({ length: 'long', source: 'longer' })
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

  it('Ctrl+Enter: the latest Them turn’s question, or the last 60 s with no clear question', async () => {
    const t = setup(() => chunks('ok'))
    t.setTranscript([
      segment('them', 'How do you handle a difficult stakeholder?', 40_000),
      segment('me', 'Sure, so first…', 30_000),
      segment('them', 'And how would you test it?', 10_000),
      segment('me', 'Let me think.', 5_000)
    ])
    t.controller.run()
    // The latest Them turn has no question: the last ~60 s (and its latest question).
    t.setTranscript([
      segment('them', 'How do you handle a difficult stakeholder?', 40_000),
      segment('me', 'Sure, so first…', 30_000),
      segment('them', 'Okay, sounds good.', 10_000)
    ])
    t.controller.run()
    // Nothing asked in the last 60 s: no question, the conversation as context.
    t.setTranscript([
      segment('them', 'Why Rust?', 90_000),
      segment('me', 'Mostly for safety.', 50_000),
      segment('them', 'Okay, sounds good.', 10_000)
    ])
    t.controller.run()
    await settle()
    expect(t.controller.history().map((e) => e.question ?? null)).toEqual([
      'How would you test it?',
      'How do you handle a difficult stakeholder?',
      null
    ])
    expect(t.requests[2]!.messages[0]!.content).toContain('Mostly for safety.')
  })

  it('prefers the question detector’s question when it judged the latest Them turn', async () => {
    const t = setup(() => chunks('ok'))
    t.deps.detectedQuestion = () => ({
      question: 'What is your caching strategy?',
      detectedAt: Date.now()
    })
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

  it('chat: answers a typed message with the whole session and the answer on screen', async () => {
    const t = setup(() => chunks('Go is fast.'))
    const first = t.controller.run({ question: 'Why Go?', source: 'ask' })
    await settle()
    const id = t.controller.chat({ message: '  make that answer simpler ', onScreenId: first })
    await settle()
    const entry = t.controller.history().find((e) => e.id === id)!
    expect(entry).toMatchObject({ question: 'make that answer simpler', source: 'ask' })
    const message = t.requests[1]!.messages[0]!.content
    expect(message).toContain('This was two minutes ago.') // the whole session, not 60 s
    expect(message).toContain('(to: Why Go?)')
    expect(message).toContain('<on_screen_answer>\nGo is fast.\n</on_screen_answer>')
    expect(message).toContain('<message>\nmake that answer simpler\n</message>')
    // An unknown or empty on-screen answer is left out.
    t.controller.chat({ message: 'what’s their tech stack?', onScreenId: 'gone' })
    await settle()
    expect(t.requests[2]!.messages[0]!.content).not.toContain('<on_screen_answer>')
  })

  it('records where a given question came from', async () => {
    const t = setup(() => chunks('ok'))
    t.controller.run({ question: 'Why Go?', source: 'auto' })
    t.controller.run({ question: 'Why Rust?', source: 'detected' })
    await settle()
    expect(t.controller.history().map((e) => e.source)).toEqual(['auto', 'detected'])
  })

  it('runs a quick action on the transcript it needs', async () => {
    const t = setup(() => chunks('- point'))
    t.controller.runAction(ACTION_TEMPLATES.recap) // whole session
    t.controller.runAction(ACTION_TEMPLATES.factcheck) // last 2 minutes
    await settle()
    expect(t.requests[0]!.messages[0]!.content).toContain('This was two minutes ago.')
    expect(t.requests[0]!.messages[0]!.content).toContain('Task (Recap so far):')
    expect(t.requests[1]!.messages[0]!.content).not.toContain('This was two minutes ago.')
    expect(t.controller.history().map((e) => [e.source, e.action, e.question])).toEqual([
      ['action', 'Recap so far', null],
      ['action', 'Fact check last claim', null]
    ])
  })

  it('regenerating a quick action keeps the action', async () => {
    const t = setup(() => chunks('x'))
    const id = t.controller.runAction(ACTION_TEMPLATES.followups)
    await settle()
    t.controller.regenerate(id, 'shorter')
    await settle()
    expect(t.controller.history()[1]).toMatchObject({
      action: 'Follow-up questions to ask',
      length: 'short'
    })
    expect(t.requests[1]!.system).toContain('exactly 3 questions')
  })

  it('sends attachments with the request and keeps them for Regenerate', async () => {
    const t = setup(() => chunks('ok'))
    const image = Buffer.from('jpeg')
    const pdf = Buffer.from('%PDF')
    const attachments = [
      {
        info: {
          id: 'a1',
          kind: 'image' as const,
          name: 'Screenshot',
          bytes: 4,
          thumbnail: 'data:x'
        },
        image,
        screenshot: true
      },
      {
        info: {
          id: 'a2',
          kind: 'pdf' as const,
          name: 'spec.pdf',
          bytes: 4,
          pages: { sent: 2, total: 2 }
        },
        pdf
      },
      { info: { id: 'a3', kind: 'text' as const, name: 'a.ts', bytes: 9 }, text: 'const a=1' }
    ]
    const id = t.controller.runAction(ACTION_TEMPLATES.say, attachments, 'screenshot')
    await settle()
    const req = t.requests[0]! as Req & { images?: Buffer[]; documents?: { name: string }[] }
    expect(req.images).toEqual([image])
    expect(req.documents?.map((d) => d.name)).toEqual(['spec.pdf'])
    expect(req.messages[0]!.content).toContain('<file name="a.ts">')
    expect(t.controller.history()[0]).toMatchObject({
      source: 'screenshot',
      attachments: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }]
    })

    t.controller.regenerate(id)
    await settle()
    expect((t.requests[1] as typeof req).images).toEqual([image])
  })

  describe('Coding mode', () => {
    const withCoding = (t: ReturnType<typeof setup>, enabled: boolean) => {
      const base = t.deps.settings()
      t.deps.settings = () => ({ ...base, codingMode: { enabled, language: 'go' } })
    }

    it('coding questions start both lanes: the approach on fast, the code on quality', async () => {
      const t = setup(() => chunks('x'))
      withCoding(t, false) // by type, whatever the setting
      const id = t.controller.run({ question: 'Implement a function to reverse a linked list.' })
      await settle()
      const [approach, code] = t.controller.history()
      expect(approach).toMatchObject({ id, lane: 'fast', kind: 'answer', coding: 'coding' })
      expect(code).toMatchObject({ lane: 'quality', kind: 'deep', parentId: id, coding: 'coding' })
      expect(t.requests[0]!.lane).toBe('fast')
      expect(t.requests[0]!.system).toContain('Give only the approach, fast')
      expect(t.requests[0]!.system).toContain('No code.')
      expect(t.requests[0]!.maxTokens).toBe(APPROACH_MAX_TOKENS)
      expect(t.requests[1]!.lane).toBe('quality')
      expect(t.requests[1]!.system).toContain('in Go, in a fenced ```go block')
      expect(t.requests[1]!.system).toContain('**Say while coding:** exactly 3 short')
      expect(t.requests[1]!.system).not.toContain('senior-level depth') // not a Deeper answer
    })

    it('system design: the outline on fast, the full design with a diagram on quality', async () => {
      const t = setup(() => chunks('x'))
      t.controller.run({ question: 'How would you design a URL shortener?' })
      await settle()
      expect(t.requests[0]!.system).toContain('Give only the outline, fast')
      const full = t.requests[1]!.system
      const order = [
        '**Requirements:**',
        '**High-level components:**',
        '**Data model:**',
        '**Scaling and trade-offs:**',
        '**Diagram:**'
      ].map((label) => full.indexOf(label))
      expect(order.every((i) => i > 0)).toBe(true)
      expect([...order].sort((a, b) => a - b)).toEqual(order)
      expect(full).toContain('```mermaid')
    })

    it('other questions stay on one lane without the coding structure', async () => {
      const t = setup(() => chunks('x'))
      t.controller.run({ question: 'Tell me about yourself.' })
      await settle()
      expect(t.requests).toHaveLength(1)
      expect(t.requests[0]!.system).not.toContain('**Approach:**')
      expect(t.controller.history()[0]!.coding).toBeUndefined()
    })

    it('the pipeline’s lanes: fast gets the approach, its deep child the full code', async () => {
      const t = setup(() => chunks('x'))
      const id = t.controller.answerQuestion({
        question: 'Implement an LRU cache.',
        lane: 'fast',
        kind: 'answer',
        questionType: 'coding'
      })
      t.controller.answerQuestion({
        question: 'Implement an LRU cache.',
        lane: 'quality',
        kind: 'deep',
        parentId: id,
        questionType: 'coding'
      })
      await settle()
      expect(t.requests[0]!.system).toContain('Give only the approach, fast')
      expect(t.requests[1]!.system).toContain('**Code:**')
      expect(t.requests[1]!.system).not.toContain('senior-level depth')
    })

    it('reads the last thing Them said when there is no question', async () => {
      const t = setup(() => chunks('x'))
      withCoding(t, true)
      t.setTranscript([
        segment('them', 'Okay, design a URL shortener for millions of users.', 1000)
      ])
      t.deps.detectedQuestion = () => null
      t.controller.run()
      await settle()
      expect(t.controller.history()[0]!.coding).toBe('system-design')
    })

    it('screenshots let the model pick coding, debugging or system design; quick actions don’t', async () => {
      const t = setup(() => chunks('x'))
      withCoding(t, false) // screenshots get it whatever the setting
      t.controller.runAction(screenshotTemplate('interview'), [], 'screenshot')
      t.controller.runAction(ACTION_TEMPLATES.recap)
      await settle()
      expect(t.controller.history().map((e) => e.coding)).toEqual(['auto', undefined])
      const system = t.requests[0]!.system
      expect(system).toContain('A bug, error or failing test (debugging)')
      expect(system).toContain('**Bug:**')
      expect(system).toContain('```diff block')
      expect(system).toContain('**Why:**')
    })

    it('Coding mode on: chat messages about code get the structure too', async () => {
      const t = setup(() => chunks('x'))
      withCoding(t, false)
      t.controller.chat({ message: 'write a function that merges two sorted arrays' })
      withCoding(t, true)
      t.controller.chat({ message: 'write a function that merges two sorted arrays' })
      await settle()
      expect(t.controller.history().map((e) => e.coding)).toEqual([undefined, 'coding'])
    })
  })

  describe('document search', () => {
    it('adds the passages found for the question, or falls back to the given documents', async () => {
      const t = setup(() => chunks('ok'))
      const base = t.deps.settings()
      t.deps.settings = () => ({
        ...base,
        docs: [{ source: 'whole.txt', text: 'Whole document text.' }]
      })
      const queries: string[] = []
      let answer: { source: string; text: string }[] | null = [
        { source: 'pricing.pdf (part 2)', text: 'Scale plan: 299 euros a month.' }
      ]
      t.deps.retrieve = async (q) => {
        queries.push(q)
        return answer
      }
      t.controller.run({ question: 'How much is the Scale plan?' })
      await settle()
      expect(queries).toEqual(['How much is the Scale plan?'])
      expect(t.requests[0]!.system).toContain('299 euros')
      expect(t.requests[0]!.system).not.toContain('Whole document text.')

      answer = null // e.g. no embedding key
      t.controller.run({ question: 'Anything else?' })
      await settle()
      expect(t.requests[1]!.system).toContain('Whole document text.')
    })

    it('an answer still searching when a newer one starts is cancelled, not streamed', async () => {
      const t = setup(() => chunks('ok'))
      let release: () => void = () => {}
      let calls = 0
      t.deps.retrieve = () =>
        ++calls === 1 ? new Promise((r) => (release = () => r(null))) : Promise.resolve(null)
      t.controller.run({ question: 'First?' })
      t.controller.run({ question: 'Second?' })
      await settle()
      release()
      await settle()
      expect(t.controller.history().map((e) => [e.question, e.state])).toEqual([
        ['First?', 'cancelled'],
        ['Second?', 'done']
      ])
      expect(t.requests).toHaveLength(1)
    })
  })
})

describe('AssistController pinned story (Context tab)', () => {
  const story = { id: 's2', title: 'Payments outage', text: 'Payments outage\nSituation: x' }

  function withPin(script: (req: Req, call: number) => AsyncIterable<string>) {
    const t = setup(script)
    let pinned: typeof story | null = story
    const used: string[] = []
    t.deps.pinnedStory = () => pinned
    t.deps.onPinnedStoryUsed = (id) => {
      used.push(id)
      if (pinned?.id === id) pinned = null
    }
    return { ...t, used, unpin: () => (pinned = null) }
  }

  it('goes into the next answer, and the pin clears when that answer finishes', async () => {
    const t = withPin(() => chunks('Answer.'))
    t.controller.run({})
    await settle()
    expect(t.requests[0]!.messages[0]!.content).toContain('<pinned_story>\nPayments outage')
    expect(t.used).toEqual(['s2'])
    // The next one doesn't have it.
    t.controller.run({})
    await settle()
    expect(t.requests[1]!.messages[0]!.content).not.toContain('<pinned_story>')
  })

  it('quick actions skip it, and a draft thrown away does not use it up', async () => {
    const t = withPin(() => chunks('Recap.'))
    t.controller.runAction(ACTION_TEMPLATES.recap)
    await settle()
    expect(t.requests[0]!.messages[0]!.content).not.toContain('<pinned_story>')
    expect(t.used).toEqual([])

    const hang = withPin((req) =>
      (async function* () {
        yield 'Draft '
        await new Promise<void>((_, reject) =>
          req.signal?.addEventListener('abort', () => reject(new LlmError('aborted', 'aborted')))
        )
      })()
    )
    const draft = hang.controller.answerQuestion({ question: 'Q?', lane: 'fast', kind: 'draft' })
    await settle()
    expect(hang.requests[0]!.messages[0]!.content).toContain('<pinned_story>')
    hang.controller.discard(draft)
    await settle()
    expect(hang.used).toEqual([])
  })

  it('a Deeper part under an answer gets its parent’s story', async () => {
    const t = withPin(() => chunks('Text.'))
    const parent = t.controller.answerQuestion({ question: 'Q?', lane: 'fast', kind: 'draft' })
    t.unpin() // e.g. used up meanwhile: the child still follows its parent
    t.controller.answerQuestion({ question: 'Q?', lane: 'quality', kind: 'deep', parentId: parent })
    await settle()
    expect(t.requests).toHaveLength(2)
    for (const r of t.requests) expect(r.messages[0]!.content).toContain('<pinned_story>')
  })
})
