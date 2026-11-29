/**
 * Draws the tray icon: a coloured dot with a thin dark rim so it reads on both light and
 * dark taskbars. Pure (no Electron), so it is unit-testable; tray.ts turns the bitmaps
 * into a NativeImage.
 */
import type { OverlayStatus } from '@shared/types'

export type Rgb = readonly [number, number, number]

export const STATUS_COLORS: Record<OverlayStatus, Rgb> = {
  idle: [156, 163, 175], // grey
  listening: [34, 197, 94], // green
  thinking: [245, 158, 11], // amber
  error: [239, 68, 68] // red
}

/** Windows picks the closest of these for the display scale (100% to 200%). */
export const TRAY_SCALES = [1, 1.25, 1.5, 1.75, 2] as const
export const TRAY_BASE_SIZE = 16

const RIM: Rgb = [17, 24, 39]

/**
 * Renders a size x size BGRA bitmap (premultiplied alpha, what NativeImage expects on
 * Windows) of an anti-aliased dot. 4x4 supersampling per pixel for smooth edges.
 */
export function renderDot(size: number, color: Rgb): Buffer {
  const buffer = Buffer.alloc(size * size * 4)
  const center = size / 2
  const outer = size * 0.42 // dot radius incl. rim
  const rimWidth = Math.max(1, size / 16)
  const inner = outer - rimWidth
  const samples = 4

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let coverage = 0
      let r = 0
      let g = 0
      let b = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples - center
          const py = y + (sy + 0.5) / samples - center
          const d = Math.hypot(px, py)
          if (d > outer) continue
          const c = d <= inner ? color : RIM
          coverage++
          r += c[0]
          g += c[1]
          b += c[2]
        }
      }
      if (coverage === 0) continue
      const total = samples * samples
      const alpha = coverage / total
      const o = (y * size + x) * 4
      // Average colour of covered samples, premultiplied by coverage.
      buffer[o] = Math.round((b / coverage) * alpha)
      buffer[o + 1] = Math.round((g / coverage) * alpha)
      buffer[o + 2] = Math.round((r / coverage) * alpha)
      buffer[o + 3] = Math.round(alpha * 255)
    }
  }
  return buffer
}
