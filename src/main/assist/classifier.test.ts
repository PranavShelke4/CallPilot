/**
 * The question classifier against 120 labelled utterances (English, Hindi / Hinglish), stage 1
 * only (stage 2 needs a live model). Prints precision / recall per type in the test output.
 *
 * Utterances stage 1 can't decide go to stage 2 in the app; here they count as "not detected",
 * so the recall printed is stage 1's floor. The thresholds at the end keep it from regressing.
 */
import { describe, expect, it } from 'vitest'
import { QUESTION_TYPES, type QuestionType } from '@shared/questionType'
import { classify, classifyStage1, shouldAnswer, type Stage2Check } from './classifier'

type Label = QuestionType | 'statement'

interface Sample {
  text: string
  label: Label
  lang?: string
  needsScreen?: boolean
}

const SAMPLES: Sample[] = [
  // --- intro (10)
  { text: 'So, tell me about yourself.', label: 'intro' },
  { text: 'Could you introduce yourself?', label: 'intro' },
  { text: 'Walk me through your resume.', label: 'intro' },
  { text: 'Tell us a little about your background.', label: 'intro' },
  { text: 'Give me a quick intro of yourself.', label: 'intro' },
  { text: 'Why don’t you start by telling me about yourself?', label: 'intro' },
  { text: 'Take me through your career so far.', label: 'intro' },
  { text: 'Apne baare mein batao.', label: 'intro', lang: 'hinglish' },
  { text: 'Apna introduction dijiye, kya karte ho aap?', label: 'intro', lang: 'hinglish' },
  { text: 'tell me about your background and what you are working on now', label: 'intro' },

  // --- behavioral (14)
  { text: 'Tell me about a time you disagreed with your manager.', label: 'behavioral' },
  { text: 'Describe a situation where you missed a deadline.', label: 'behavioral' },
  { text: 'Give me an example of when you took ownership of a problem.', label: 'behavioral' },
  { text: 'How did you handle a difficult stakeholder?', label: 'behavioral' },
  { text: 'What is your biggest weakness?', label: 'behavioral' },
  { text: 'What would you say is your greatest strength?', label: 'behavioral' },
  { text: 'Have you ever had to deliver bad news to a client?', label: 'behavioral' },
  { text: 'Tell me about a failure and what you learned from it.', label: 'behavioral' },
  { text: 'What was your proudest achievement last year?', label: 'behavioral' },
  { text: 'How do you work under pressure with a tight deadline?', label: 'behavioral' },
  { text: 'Walk me through a time you led a team through a conflict.', label: 'behavioral' },
  {
    text: 'Koi aisa time batao jab aapka team mein conflict hua.',
    label: 'behavioral',
    lang: 'hinglish'
  },
  { text: 'tell me about a mistake you made in production', label: 'behavioral' },
  {
    text: 'Describe a time you went above and beyond for a customer. What happened?',
    label: 'behavioral'
  },

  // --- technical (16)
  { text: 'How does Kafka guarantee message ordering?', label: 'technical' },
  { text: 'Can you explain the difference between REST and gRPC?', label: 'technical' },
  { text: 'What is eventual consistency?', label: 'technical' },
  { text: 'How do database indexes work?', label: 'technical' },
  { text: 'Why would you choose Postgres over MongoDB?', label: 'technical' },
  {
    text: 'Explain how you would handle authentication in a microservice setup.',
    label: 'technical'
  },
  { text: 'What’s your approach to testing a data pipeline?', label: 'technical' },
  { text: 'How do you deal with race conditions in concurrent code?', label: 'technical' },
  { text: 'What are the trade-offs of caching at the CDN?', label: 'technical' },
  { text: 'How would you make an API idempotent?', label: 'technical' },
  { text: 'Kubernetes mein deployment kaise karte ho?', label: 'technical', lang: 'hinglish' },
  { text: 'Explain what a deadlock is and how you avoid it.', label: 'technical' },
  { text: 'how do you monitor latency in production', label: 'technical' },
  {
    text: 'What happens when a Kafka consumer crashes? And how do you recover?',
    label: 'technical'
  },
  { text: 'Do you have experience with event-driven architecture?', label: 'technical' },
  { text: 'Can you explain the error in this stack trace?', label: 'technical', needsScreen: true },

  // --- coding (12)
  { text: 'Write a function to reverse a linked list.', label: 'coding' },
  { text: 'Implement an LRU cache.', label: 'coding' },
  { text: 'Find the longest substring without repeating characters.', label: 'coding' },
  { text: 'What is the time complexity of your solution?', label: 'coding' },
  { text: 'Can you write a SQL query to find the second highest salary?', label: 'coding' },
  { text: 'How would you detect a cycle in a graph?', label: 'coding' },
  {
    text: 'Given an array of integers, return the two numbers that add up to a target.',
    label: 'coding'
  },
  { text: 'Explain how binary search works.', label: 'coding' },
  { text: 'Sort this array without using the built-in sort.', label: 'coding' },
  { text: 'Can you optimize the function on the screen?', label: 'coding', needsScreen: true },
  { text: 'Reverse a string in place, then tell me the space complexity.', label: 'coding' },
  {
    text: 'Ek function likho jo array reverse kare, kya aap kar sakte ho?',
    label: 'coding',
    lang: 'hinglish'
  },

  // --- system design (10)
  { text: 'How would you design a URL shortener?', label: 'system_design' },
  { text: 'Design a rate limiter for our public API.', label: 'system_design' },
  { text: 'How would you design a chat system like WhatsApp?', label: 'system_design' },
  { text: 'Walk me through how you would design a notification service.', label: 'system_design' },
  { text: 'How would you scale this to ten million users?', label: 'system_design' },
  { text: 'Design a news feed. What are the main components?', label: 'system_design' },
  {
    text: 'How would you architect a payments ledger that never loses money?',
    label: 'system_design'
  },
  { text: 'Can you design a distributed cache?', label: 'system_design' },
  {
    text: 'Look at this diagram and tell me how you would design the storage layer.',
    label: 'system_design',
    needsScreen: true
  },
  {
    text: 'Ek video streaming platform design karo, kaise karoge?',
    label: 'system_design',
    lang: 'hinglish'
  },

  // --- hr / salary (12)
  { text: 'What are your salary expectations?', label: 'hr_salary' },
  { text: 'What is your notice period?', label: 'hr_salary' },
  { text: 'When can you start?', label: 'hr_salary' },
  { text: 'Are you open to relocating to Bangalore?', label: 'hr_salary' },
  { text: 'Why are you leaving your current job?', label: 'hr_salary' },
  { text: 'What is your current CTC?', label: 'hr_salary' },
  { text: 'Do you need visa sponsorship?', label: 'hr_salary' },
  { text: 'Are you okay with a hybrid setup, three days in office?', label: 'hr_salary' },
  { text: 'Do you have any other offers right now?', label: 'hr_salary' },
  { text: 'Expected CTC kitna hai aapka?', label: 'hr_salary', lang: 'hinglish' },
  { text: 'what compensation are you looking for', label: 'hr_salary' },
  { text: 'How soon can you join? Is your notice period negotiable?', label: 'hr_salary' },

  // --- company (8)
  { text: 'Why do you want to join us?', label: 'company' },
  { text: 'What do you know about our company?', label: 'company' },
  { text: 'Why this role?', label: 'company' },
  { text: 'What interests you about this position?', label: 'company' },
  { text: 'Why do you want to work here?', label: 'company' },
  { text: 'What attracted you to us?', label: 'company' },
  { text: 'Why do you want this job and not something at a bigger company?', label: 'company' },
  { text: 'why us', label: 'company' },

  // --- small talk (10)
  { text: 'How are you doing today?', label: 'smalltalk' },
  { text: 'Can you hear me okay?', label: 'smalltalk' },
  { text: 'How was your weekend?', label: 'smalltalk' },
  { text: 'Hi, how are you?', label: 'smalltalk' },
  { text: 'Can you see my screen?', label: 'smalltalk' },
  { text: 'Is my audio clear?', label: 'smalltalk' },
  { text: 'Shall we get started?', label: 'smalltalk' },
  { text: 'Aap kaise ho?', label: 'smalltalk', lang: 'hinglish' },
  { text: 'How’s your day going so far?', label: 'smalltalk' },
  { text: 'Meri awaaz aa rahi hai kya?', label: 'smalltalk', lang: 'hinglish' },

  // --- clarification (8)
  { text: 'Sorry, could you repeat that?', label: 'clarification' },
  { text: 'What do you mean by eventual consistency here?', label: 'clarification' },
  { text: 'Can you clarify what you meant by the second point?', label: 'clarification' },
  { text: 'Did you mean the read path or the write path?', label: 'clarification' },
  { text: 'Sorry, I didn’t catch that. One more time?', label: 'clarification' },
  { text: 'Could you rephrase that?', label: 'clarification' },
  { text: 'Matlab, aap kya keh rahe ho?', label: 'clarification', lang: 'hinglish' },
  { text: 'Pardon?', label: 'clarification' },

  // --- other questions (8)
  { text: 'What does your pricing look like for a team of fifty?', label: 'other' },
  { text: 'Who else is joining from your side?', label: 'other' },
  { text: 'Do you have any questions for us?', label: 'other' },
  { text: 'What did you think of the city so far?', label: 'other' },
  { text: 'Is there anything else you want to add?', label: 'other' },
  { text: 'What would you like to cover next?', label: 'other' },
  { text: 'Kya aapke paas koi sawal hai?', label: 'other', lang: 'hinglish' },
  { text: 'Would Thursday at three work for the follow-up?', label: 'other' },

  // --- statements (12): not questions
  { text: 'We moved to Kafka last year.', label: 'statement' },
  { text: 'Thanks, that was a great answer.', label: 'statement' },
  { text: 'Okay.', label: 'statement' },
  { text: 'Our team is about twelve engineers.', label: 'statement' },
  { text: 'What I liked was your answer on caching.', label: 'statement' },
  { text: 'That makes sense.', label: 'statement' },
  { text: 'Let me share my screen.', label: 'statement' },
  { text: 'I think we are running a bit over time.', label: 'statement' },
  { text: 'Achha, theek hai.', label: 'statement', lang: 'hinglish' },
  { text: 'Design was the hardest part of the project for us.', label: 'statement' },
  { text: 'We will get back to you by Friday.', label: 'statement' },
  { text: 'Maine bhi yahi socha tha.', label: 'statement', lang: 'hinglish' }
]

const LABELS: Label[] = [...QUESTION_TYPES, 'statement']

function evaluate() {
  const rows = SAMPLES.map((s) => {
    const c = classifyStage1(s.text, { language: s.lang ?? 'en' })
    // Uncertain → stage 2 in the app; not detected here.
    const predicted: Label = c.isQuestion ? c.type : 'statement'
    return { sample: s, c, predicted }
  })
  const perType = LABELS.map((label) => {
    const tp = rows.filter((r) => r.sample.label === label && r.predicted === label).length
    const fp = rows.filter((r) => r.sample.label !== label && r.predicted === label).length
    const fn = rows.filter((r) => r.sample.label === label && r.predicted !== label).length
    return {
      label,
      n: tp + fn,
      precision: tp + fp ? tp / (tp + fp) : 1,
      recall: tp + fn ? tp / (tp + fn) : 1
    }
  })
  const isQ = (l: Label) => l !== 'statement'
  const qtp = rows.filter((r) => isQ(r.sample.label) && isQ(r.predicted)).length
  const qfp = rows.filter((r) => !isQ(r.sample.label) && isQ(r.predicted)).length
  const qfn = rows.filter((r) => isQ(r.sample.label) && !isQ(r.predicted)).length
  const detectedQuestions = rows.filter((r) => isQ(r.sample.label) && isQ(r.predicted))
  return {
    rows,
    perType,
    question: { precision: qtp / (qtp + qfp), recall: qtp / (qtp + qfn) },
    typeAccuracy:
      detectedQuestions.filter((r) => r.predicted === r.sample.label).length /
      detectedQuestions.length,
    toStage2: rows.filter((r) => r.c.stage1 === 'uncertain').length
  }
}

const pct = (x: number) => `${(x * 100).toFixed(0).padStart(3)}%`

describe('question classifier: 120 labelled utterances (stage 1)', () => {
  const result = evaluate()

  it('has 120 samples covering every type', () => {
    expect(SAMPLES).toHaveLength(120)
    for (const label of LABELS) expect(SAMPLES.some((s) => s.label === label)).toBe(true)
  })

  it('prints precision / recall per type', () => {
    const lines = [
      '',
      'Question classifier, stage 1 (heuristics) on 120 labelled utterances',
      'type            n   precision  recall',
      ...result.perType.map(
        (t) =>
          `${t.label.padEnd(14)} ${String(t.n).padStart(3)}   ${pct(t.precision)}      ${pct(t.recall)}`
      ),
      `question?          precision ${pct(result.question.precision)}  recall ${pct(result.question.recall)}`,
      `type accuracy (detected questions): ${pct(result.typeAccuracy)}`,
      `sent to stage 2 (uncertain): ${result.toStage2}`,
      ...result.rows
        .filter((r) => r.predicted !== r.sample.label)
        .map(
          (r) =>
            `  miss: "${r.sample.text}" → ${r.predicted} (expected ${r.sample.label}; ${r.c.reason})`
        )
    ]
    console.log(lines.join('\n'))
    expect(result.perType).toHaveLength(LABELS.length)
  })

  it('meets the quality bar', () => {
    // Stage 1 must almost never call a statement a question...
    expect(result.question.precision).toBeGreaterThanOrEqual(0.95)
    // ...and catch most questions itself (stage 2 gets the uncertain rest).
    expect(result.question.recall).toBeGreaterThanOrEqual(0.85)
    expect(result.typeAccuracy).toBeGreaterThanOrEqual(0.85)
  })

  it('flags questions that need the screen', () => {
    // Uncertain ones get needsScreen from stage 2.
    const decided = SAMPLES.filter((x) => x.needsScreen)
      .map((s) => classifyStage1(s.text, { language: s.lang ?? 'en' }))
      .filter((c) => c.stage1 === 'question')
    expect(decided.length).toBeGreaterThanOrEqual(2)
    for (const c of decided) expect(c.needsScreen, c.cleanedQuestion).toBe(true)
    expect(
      classifyStage1('How does Kafka guarantee ordering?', { language: 'en' }).needsScreen
    ).toBe(false)
  })
})

describe('classifier behaviour', () => {
  it('keeps every part of a multi-part question', () => {
    const c = classifyStage1(
      'We store events in Kafka. How would you replay them after an outage? And how would you make sure nothing is processed twice? Also, how do you monitor lag?',
      { language: 'en' }
    )
    expect(c.isQuestion).toBe(true)
    expect(c.cleanedQuestion).toContain('How would you replay them after an outage?')
    expect(c.cleanedQuestion.toLowerCase()).toContain(
      'how would you make sure nothing is processed twice?'
    )
    expect(c.cleanedQuestion).toContain('how do you monitor lag?')
  })

  it('labels small talk, and does not answer it by default', () => {
    const c = classifyStage1('Can you hear me?', { language: 'en' })
    expect(c).toMatchObject({ isQuestion: true, type: 'smalltalk' })
    expect(shouldAnswer(c, true)).toBe(false)
    expect(shouldAnswer(c, false)).toBe(true)
  })

  it('treats imperative prompts as questions', () => {
    for (const text of [
      'Design a rate limiter.',
      'Implement the cache.',
      'Compare these two approaches.'
    ]) {
      expect(classifyStage1(text, { language: 'en' }).isQuestion, text).toBe(true)
    }
  })

  it('asks stage 2 only when stage 1 is unsure, with the JSON result', async () => {
    const calls: string[] = []
    const stage2: Stage2Check = async (utterance) => {
      calls.push(utterance)
      return {
        isQuestion: true,
        type: 'technical',
        cleanedQuestion: 'How did you approach the rewrite?',
        needsScreen: false
      }
    }
    const sure = await classify('Tell me about yourself.', { language: 'en', stage2 })
    expect(sure.source).toBe('heuristic')
    expect(calls).toEqual([])
    const unsure = await classify('how you approached the rewrite is what I want to understand', {
      language: 'en',
      stage2
    })
    expect(calls).toHaveLength(1)
    expect(unsure).toMatchObject({
      isQuestion: true,
      type: 'technical',
      cleanedQuestion: 'How did you approach the rewrite?',
      source: 'llm'
    })
  })

  it('stage 1 is fast (≤2 ms per utterance)', () => {
    const started = performance.now()
    const rounds = 10
    for (let i = 0; i < rounds; i++)
      for (const s of SAMPLES) classifyStage1(s.text, { language: 'en' })
    const perUtterance = (performance.now() - started) / (rounds * SAMPLES.length)
    expect(perUtterance).toBeLessThan(2)
  })
})
