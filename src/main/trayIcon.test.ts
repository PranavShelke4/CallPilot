import { describe, expect, it } from 'vitest'
import { renderDot, STATUS_COLORS } from './trayIcon'

function pixel(buffer: Buffer, size: number, x: number, y: number) {
  const o = (y * size + x) * 4
  return { b: buffer[o]!, g: buffer[o + 1]!, r: buffer[o + 2]!, a: buffer[o + 3]! }
}

describe('renderDot', () => {
  it.each([16, 20, 24, 28, 32])('renders a %ipx BGRA bitmap', (size) => {
    expect(renderDot(size, STATUS_COLORS.idle).length).toBe(size * size * 4)
  })

  it.each(Object.entries(STATUS_COLORS))(
    'fills the center with the %s colour',
    (_status, color) => {
      const size = 32
      expect(pixel(renderDot(size, color), size, 16, 16)).toEqual({
        r: color[0],
        g: color[1],
        b: color[2],
        a: 255
      })
    }
  )

  it('leaves the corners transparent', () => {
    const size = 32
    const dot = renderDot(size, STATUS_COLORS.listening)
    for (const [x, y] of [
      [0, 0],
      [31, 0],
      [0, 31],
      [31, 31]
    ] as const) {
      expect(pixel(dot, size, x, y).a).toBe(0)
    }
  })

  it('anti-aliases the edge and keeps alpha premultiplied', () => {
    const size = 32
    const dot = renderDot(size, STATUS_COLORS.error)
    const row = Array.from({ length: size }, (_, x) => pixel(dot, size, x, 16))
    expect(row.some((p) => p.a > 0 && p.a < 255)).toBe(true)
    for (const p of row) {
      expect(p.r).toBeLessThanOrEqual(p.a)
      expect(p.g).toBeLessThanOrEqual(p.a)
      expect(p.b).toBeLessThanOrEqual(p.a)
    }
  })

  it('gives each status a distinct colour', () => {
    const keys = Object.values(STATUS_COLORS).map((c) => c.join(','))
    expect(new Set(keys).size).toBe(keys.length)
  })
})
