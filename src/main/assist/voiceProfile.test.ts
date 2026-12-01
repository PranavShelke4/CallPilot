import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { learnedRules, SUMMARY_EVERY } from '@shared/voice'
import { buildSystemPrefix } from '../llm/promptBuilder'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const feedback = await import('./feedback')
const { buildSummaryMessages, needsSummary, parseSummary, VoiceLearner } =
  await import('./voiceProfile')

const tempFile = () => join(mkdtempSync(join(tmpdir(), 'cp-voice-')), 'voice-profile.json')

describe('feedback signals', () => {
  it('records ratings, Shorter / Expand clicks and Report edits, counting each', () => {
    const path = tempFile()
    feedback.saveRating({ id: 'a', question: 'Q?', answer: 'A' }, 1, path)
    feedback.saveAdjustment({ id: 'a', question: 'Q?' }, 'shorter', path)
    feedback.saveEdit({ id: 'b', question: 'Q2?', before: 'Long text', after: 'Short' }, path)
    // The latest edit of an answer replaces the earlier one.
    feedback.saveEdit({ id: 'b', question: 'Q2?', before: 'Short', after: 'Shorter' }, path)
    const data = feedback.readVoiceProfile(path)
    expect(data.ratings).toHaveLength(1)
    expect(data.adjustments).toMatchObject([{ id: 'a', kind: 'shorter' }])
    expect(data.edits).toMatchObject([{ id: 'b', after: 'Shorter' }])
    expect(data.signals).toBe(4)
    // Removing a rating isn't a new signal.
    feedback.saveRating({ id: 'a', question: 'Q?', answer: 'A' }, null, path)
    expect(feedback.readVoiceProfile(path).signals).toBe(4)
  })

  it('reads a version 1 file (ratings only)', () => {
    const path = tempFile()
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        ratings: [{ id: 'a', question: 'Q', answer: 'A', rating: 1, at: '2026-01-01' }]
      })
    )
    expect(feedback.readVoiceProfile(path)).toMatchObject({
      signals: 1,
      summarizedAt: 0,
      preferences: null,
      adjustments: [],
      edits: []
    })
  })
})

describe('voice profile summary', () => {
  it('is due every SUMMARY_EVERY signals', () => {
    const data = feedback.readVoiceProfile(tempFile())
    expect(SUMMARY_EVERY).toBe(10)
    expect(needsSummary({ ...data, signals: 9 })).toBe(false)
    expect(needsSummary({ ...data, signals: 10 })).toBe(true)
    expect(needsSummary({ ...data, signals: 19, summarizedAt: 10 })).toBe(false)
  })

  it('sends ratings, click counts, edits and the earlier preferences', () => {
    const path = tempFile()
    feedback.saveRating({ id: 'a', question: 'Why Go?', answer: 'Mostly for speed.' }, 1, path)
    feedback.saveRating({ id: 'b', question: 'Why Rust?', answer: 'Synergy!' }, -1, path)
    feedback.saveAdjustment({ id: 'a', question: 'Why Go?' }, 'shorter', path)
    feedback.saveEdit({ id: 'c', question: 'Q', before: 'Leverage synergy', after: 'Use it' }, path)
    const content = buildSummaryMessages(feedback.readVoiceProfile(path))[0]!.content
    expect(content).toContain('LIKED | Q: Why Go?')
    expect(content).toContain('DISLIKED | Q: Why Rust?')
    expect(content).toContain('Shorter 1 times, Expand 0 times')
    expect(content).toContain('BEFORE: Leverage synergy\nAFTER: Use it')
    expect(content).toContain('No earlier preferences.')
  })

  it('parses the reply: phrases capped and deduplicated, avoiding wins', () => {
    const p = parseSummary(
      '```json\n{"length": "shorter", "tone": " direct ", "use": ["in my experience", "in my experience", "to be honest"], "avoid": ["To be honest", "synergy"]}\n```',
      12,
      new Date('2026-12-01T00:00:00Z')
    )
    expect(p).toEqual({
      length: 'shorter',
      tone: 'direct',
      use: ['in my experience'],
      avoid: ['To be honest', 'synergy'],
      basedOn: 12,
      updatedAt: '2026-12-01T00:00:00.000Z'
    })
    expect(parseSummary('{"length": "huge", "tone": "", "use": [], "avoid": []}', 1).length).toBe(
      'as-is'
    )
    expect(() => parseSummary('no json', 1)).toThrow()
  })

  it('summarises once per 10 signals, one at a time, and retries after a failure', async () => {
    const path = tempFile()
    const replies = [
      Promise.reject(new Error('timeout')),
      Promise.resolve('{"length": "shorter", "tone": "plain", "use": [], "avoid": ["synergy"]}')
    ]
    const complete = vi.fn(() => replies.shift()!)
    const learner = new VoiceLearner({
      read: () => feedback.readVoiceProfile(path),
      save: (p, at) => void feedback.savePreferences(p, at, path),
      complete
    })
    for (let i = 0; i < 9; i++)
      feedback.saveRating({ id: `a${i}`, question: 'Q', answer: 'A' }, 1, path)
    expect(await learner.maybeSummarize()).toBe(false)
    expect(complete).not.toHaveBeenCalled()
    feedback.saveRating({ id: 'a9', question: 'Q', answer: 'A' }, -1, path)
    expect(await learner.maybeSummarize()).toBe(false) // the call failed
    const [first, second] = [learner.maybeSummarize(), learner.maybeSummarize()]
    expect(await first).toBe(true)
    expect(await second).toBe(true) // the same run
    expect(complete).toHaveBeenCalledTimes(2)
    expect(feedback.readVoiceProfile(path)).toMatchObject({
      summarizedAt: 10,
      preferences: { length: 'shorter', tone: 'plain', avoid: ['synergy'], basedOn: 10 }
    })
    expect(await learner.maybeSummarize()).toBe(false) // nothing new
  })

  it('goes into the session-static prompt prefix', () => {
    const learned = {
      length: 'shorter' as const,
      tone: 'plain and direct',
      use: ['in my experience'],
      avoid: ['synergy'],
      basedOn: 10,
      updatedAt: '2026-12-01T00:00:00.000Z'
    }
    expect(learnedRules(null)).toBe('')
    const base = {
      mode: 'interview' as const,
      answer: {
        format: 'bullets' as const,
        length: 'medium' as const,
        tone: 'professional' as const
      },
      language: 'en'
    }
    const prefix = buildSystemPrefix({ ...base, voice: { preferred: [], banned: [], learned } })
    expect(prefix).toContain('Learned from the user’s feedback on earlier answers')
    expect(prefix).toContain('- They prefer answers a bit shorter than the length rule gives.')
    expect(prefix).toContain('- Tone they like: plain and direct.')
    expect(prefix).toContain('“in my experience”')
    expect(prefix).toContain('(avoid): “synergy”')
    expect(buildSystemPrefix({ ...base, voice: { preferred: [], banned: [] } })).not.toContain(
      'Learned from'
    )
  })
})
