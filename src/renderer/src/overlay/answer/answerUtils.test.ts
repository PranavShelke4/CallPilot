import { describe, expect, it } from 'vitest'
import { firstLineReady } from './answerUtils'

describe('firstLineReady', () => {
  it('needs a line break, a line of text, or a finished answer', () => {
    expect(firstLineReady('', 'streaming')).toBe(false)
    expect(firstLineReady('Use a token', 'streaming')).toBe(false)
    expect(firstLineReady('Use a token bucket per key.\n- ', 'streaming')).toBe(true)
    expect(firstLineReady('x'.repeat(80), 'streaming')).toBe(true)
    expect(firstLineReady('Yes.', 'done')).toBe(true) // a short answer is one line
    expect(firstLineReady('  \n', 'done')).toBe(false)
  })
})
