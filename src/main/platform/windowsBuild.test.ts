import { describe, expect, it } from 'vitest'
import { captureExclusionSupport, parseWindowsBuild } from './windowsBuild'

describe('parseWindowsBuild', () => {
  it.each([
    ['10.0.26300', 26300],
    ['10.0.19041', 19041],
    ['10.0.18363', 18363],
    ['6.1.7601', 7601]
  ])('parses %s', (release, build) => {
    expect(parseWindowsBuild(release)).toBe(build)
  })

  it.each(['', '10.0', 'garbage', '10.0.abc'])('returns null for "%s"', (release) => {
    expect(parseWindowsBuild(release)).toBeNull()
  })
})

describe('captureExclusionSupport', () => {
  it('is supported from build 19041 (Windows 10 2004)', () => {
    expect(captureExclusionSupport('win32', '10.0.19041')).toEqual({
      kind: 'supported',
      build: 19041
    })
  })

  it('falls back to a black box below 19041', () => {
    expect(captureExclusionSupport('win32', '10.0.18363')).toEqual({
      kind: 'black-box',
      build: 18363
    })
  })

  it('reports unknown when the build cannot be parsed', () => {
    expect(captureExclusionSupport('win32', 'weird')).toEqual({ kind: 'unknown', release: 'weird' })
  })

  it('does not apply outside Windows', () => {
    expect(captureExclusionSupport('darwin', '24.0.0')).toEqual({ kind: 'not-windows' })
  })
})
