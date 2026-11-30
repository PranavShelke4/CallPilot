import { describe, expect, it } from 'vitest'
import { splitBlocks } from './blocks'

describe('splitBlocks', () => {
  it('splits paragraphs at blank lines', () => {
    expect(splitBlocks('First line.\n\nSecond para\nstill second.')).toEqual([
      'First line.',
      'Second para\nstill second.'
    ])
  })

  it('keeps a code fence (with blank lines) in one block, even while open', () => {
    const md = 'Intro\n\n```python\ndef f():\n\n    return 1\n```\n\nAfter'
    expect(splitBlocks(md)).toEqual(['Intro', '```python\ndef f():\n\n    return 1\n```', 'After'])
    expect(splitBlocks('Intro\n\n```js\nconst a = 1\n\nconst b')).toEqual([
      'Intro',
      '```js\nconst a = 1\n\nconst b'
    ])
  })

  it('keeps a loose list together', () => {
    expect(splitBlocks('- one\n\n- two\n\nEnd')).toEqual(['- one\n\n- two', 'End'])
  })

  it('finished blocks stay identical as more text streams in', () => {
    const a = splitBlocks('Para one.\n\nPara tw')
    const b = splitBlocks('Para one.\n\nPara two is longer now')
    expect(b[0]).toBe(a[0])
  })
})
