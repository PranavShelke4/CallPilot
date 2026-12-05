import { describe, expect, it } from 'vitest'
import { answerGraceMs, parseVoice, speechChunks } from './practice'

describe('parseVoice', () => {
  it('reads the setting', () => {
    expect(parseVoice('')).toEqual({ kind: 'auto' })
    expect(parseVoice('openai:nova')).toEqual({ kind: 'openai', name: 'nova' })
    expect(parseVoice('openai:robot')).toEqual({ kind: 'auto' })
    expect(parseVoice('system:Microsoft Zira')).toEqual({ kind: 'system', name: 'Microsoft Zira' })
    expect(parseVoice('system:')).toEqual({ kind: 'auto' })
  })
})

describe('speechChunks', () => {
  it('keeps sentences together up to the limit', () => {
    expect(speechChunks('Hi there.  Tell me about yourself? Thanks!')).toEqual([
      'Hi there. Tell me about yourself? Thanks!'
    ])
    expect(speechChunks('One two. Three four. Five', 12)).toEqual([
      'One two.',
      'Three four.',
      'Five'
    ])
    expect(speechChunks('   ')).toEqual([])
  })
})

it('rapid-fire waits less after an answer', () => {
  expect(answerGraceMs('rapid')).toBeLessThan(answerGraceMs('behavioral'))
})
