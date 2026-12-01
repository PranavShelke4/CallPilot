import { describe, expect, it } from 'vitest'
import { AUTO_ANSWER_INTERVAL_MS, autoAnswerDecision, RateLimiter } from './autoAnswer'

describe('RateLimiter / autoAnswerDecision', () => {
  it('allows one auto answer per 3 s; questions in between stay as chips', () => {
    expect(AUTO_ANSWER_INTERVAL_MS).toBe(3000)
    let now = 0
    const limiter = new RateLimiter(AUTO_ANSWER_INTERVAL_MS, () => now)
    expect(autoAnswerDecision(true, limiter)).toBe('answer')
    now = 2999
    expect(autoAnswerDecision(true, limiter)).toBe('rate-limited')
    now = 3000
    expect(autoAnswerDecision(true, limiter)).toBe('answer')
    now = 4000
    expect(autoAnswerDecision(true, limiter)).toBe('rate-limited')
  })

  it('refused attempts do not extend the wait', () => {
    let now = 0
    const limiter = new RateLimiter(5000, () => now)
    limiter.tryAcquire()
    now = 3000
    expect(limiter.tryAcquire()).toBe(false)
    now = 5000
    expect(limiter.tryAcquire()).toBe(true)
  })

  it('does nothing (and uses no slot) when Auto Answer is off', () => {
    const limiter = new RateLimiter(5000, () => 0)
    expect(autoAnswerDecision(false, limiter)).toBe('off')
    expect(autoAnswerDecision(true, limiter)).toBe('answer')
  })

  it('a new session resets the limit', () => {
    const limiter = new RateLimiter(5000, () => 0)
    limiter.tryAcquire()
    limiter.reset()
    expect(limiter.tryAcquire()).toBe(true)
  })
})
