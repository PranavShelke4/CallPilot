import { describe, expect, it } from 'vitest'
import { detectCodingKind } from './coding'

describe('detectCodingKind', () => {
  it.each([
    [
      'Given an array of integers, return indices of the two numbers that add up to a target.',
      'coding'
    ],
    ['Can you implement a function that reverses a linked list?', 'coding'],
    ['What is the time complexity of your solution?', 'coding'],
    ['Write a SQL query to find the second highest salary.', 'coding'],
    ['Find the longest substring without repeating characters.', 'coding'],
    ['How would you detect a cycle in a graph?', 'coding'],
    ['Explain how binary search works.', 'coding'],
    ['Design a URL shortener like TinyURL.', 'system-design'],
    ['How would you design a rate limiter and implement it?', 'system-design'],
    ['Walk me through the architecture for a chat app with millions of users.', 'system-design'],
    ['Let’s do a system design round: a news feed.', 'system-design']
  ])('%s -> %s', (text, kind) => {
    expect(detectCodingKind(text)).toBe(kind)
  })

  it.each([
    'Tell me about yourself.',
    'The graph shows our revenue doubling this year.',
    'It was sort of a tough quarter, so we set new targets.',
    'What is your notice period?',
    'Can you send the pricing document after the call?',
    'How does your team handle conflict?'
  ])('not coding: %s', (text) => {
    expect(detectCodingKind(text)).toBeNull()
  })
})
