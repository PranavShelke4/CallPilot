import { afterAll, describe, expect, it } from 'vitest'
import { parseReply, WindowsWindowLister } from './windowList'

describe('parseReply', () => {
  it('reads the windows (one window comes as an object) and the CPU time', () => {
    expect(
      parseReply('{"w":[{"p":"Zoom","t":"Zoom Meeting"},{"p":"x","t":""}],"cpu":812.5}')
    ).toEqual({
      windows: [{ title: 'Zoom Meeting', process: 'Zoom' }],
      cpuMs: 812.5
    })
    expect(parseReply('{"w":{"p":"chrome","t":"Meet"},"cpu":1}').windows).toHaveLength(1)
    expect(parseReply('{"w":null}')).toEqual({ windows: [], cpuMs: null })
  })
})

// The real helper, on Windows: it lists windows and each check stays within the CPU budget
// (under 1% at one check per 5 s = 50 ms).
describe.skipIf(process.platform !== 'win32')('WindowsWindowLister (live)', () => {
  const lister = new WindowsWindowLister()
  afterAll(() => lister.dispose())

  it('lists windows for a few ms of CPU per check', { timeout: 60_000 }, async () => {
    const first = await lister.list()
    expect(Array.isArray(first.windows)).toBe(true)
    const runs = 10
    let before = first.cpuMs!
    const perCheck: number[] = []
    for (let i = 0; i < runs; i++) {
      const next = await lister.list()
      perCheck.push(next.cpuMs! - before)
      before = next.cpuMs!
    }
    const avg = perCheck.reduce((a, b) => a + b, 0) / runs
    console.log(
      `window check: ${avg.toFixed(1)} ms CPU on average (${perCheck.map((n) => n.toFixed(0)).join(', ')})`
    )
    expect(avg).toBeLessThan(50)
  })
})
