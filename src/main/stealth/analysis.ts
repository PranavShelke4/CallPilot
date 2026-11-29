/**
 * Pixel analysis for the capture test (no Electron imports, so it is unit-testable).
 *
 * The test takes two screen captures: a reference with the overlay hidden, and a test
 * capture with the overlay shown (filled with a magenta marker when stealth mode is on).
 * If content protection works, the overlay's region in the test capture matches the
 * reference, i.e. the background.
 *
 * Bitmaps are 4 bytes per pixel. Electron's NativeImage.toBitmap() is BGRA on Windows;
 * every check here is symmetric in R and B (magenta, black, per-channel difference),
 * so the channel order doesn't matter.
 */
import type { CaptureVerdict } from '@shared/stealth'

export interface Bitmap {
  data: Uint8Array
  width: number
  height: number
}

export interface PixelRect {
  x: number
  y: number
  width: number
  height: number
}

export const MARKER_RGB = { r: 255, g: 0, b: 255 } as const

const isMarker = (c0: number, c1: number, c2: number) => c0 > 190 && c2 > 190 && c1 < 90
const isBlack = (c0: number, c1: number, c2: number) => c0 < 18 && c1 < 18 && c2 < 18

/**
 * Maps the overlay's bounds (DIP, screen coordinates) to a pixel rect in a capture of
 * `display`, shrunk by `inset` on each side to skip rounded corners and edges.
 */
export function overlayRegionInImage(
  overlay: PixelRect,
  displayBounds: PixelRect,
  image: { width: number; height: number },
  inset = 0.12
): PixelRect {
  const sx = image.width / displayBounds.width
  const sy = image.height / displayBounds.height
  const x0 = (overlay.x - displayBounds.x + overlay.width * inset) * sx
  const y0 = (overlay.y - displayBounds.y + overlay.height * inset) * sy
  const x1 = (overlay.x - displayBounds.x + overlay.width * (1 - inset)) * sx
  const y1 = (overlay.y - displayBounds.y + overlay.height * (1 - inset)) * sy
  const cx0 = Math.max(0, Math.min(image.width, Math.round(x0)))
  const cy0 = Math.max(0, Math.min(image.height, Math.round(y0)))
  const cx1 = Math.max(0, Math.min(image.width, Math.round(x1)))
  const cy1 = Math.max(0, Math.min(image.height, Math.round(y1)))
  return { x: cx0, y: cy0, width: Math.max(0, cx1 - cx0), height: Math.max(0, cy1 - cy0) }
}

export interface RegionStats {
  markerRatio: number
  blackRatio: number
  samples: number
}

/** Visits every `step`-th pixel of `rect` in both bitmaps (same size). */
function forEachSample(
  rect: PixelRect,
  width: number,
  step: number,
  visit: (offset: number) => void
): number {
  let samples = 0
  for (let y = rect.y; y < rect.y + rect.height; y += step) {
    for (let x = rect.x; x < rect.x + rect.width; x += step) {
      visit((y * width + x) * 4)
      samples++
    }
  }
  return samples
}

export function regionStats(bitmap: Bitmap, rect: PixelRect, step = 2): RegionStats {
  let marker = 0
  let black = 0
  const d = bitmap.data
  const samples = forEachSample(rect, bitmap.width, step, (o) => {
    const c0 = d[o]!
    const c1 = d[o + 1]!
    const c2 = d[o + 2]!
    if (isMarker(c0, c1, c2)) marker++
    if (isBlack(c0, c1, c2)) black++
  })
  return {
    markerRatio: samples ? marker / samples : 0,
    blackRatio: samples ? black / samples : 0,
    samples
  }
}

/** Mean absolute per-channel difference (0-255) between two same-size bitmaps in `rect`. */
export function meanAbsDiff(a: Bitmap, b: Bitmap, rect: PixelRect, step = 2): number {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error('Captures have different sizes')
  }
  let total = 0
  const samples = forEachSample(rect, a.width, step, (o) => {
    total +=
      Math.abs(a.data[o]! - b.data[o]!) +
      Math.abs(a.data[o + 1]! - b.data[o + 1]!) +
      Math.abs(a.data[o + 2]! - b.data[o + 2]!)
  })
  return samples ? total / (samples * 3) : 0
}

export const THRESHOLDS = {
  /** Region counts as "showing the marker" above this share of magenta pixels. */
  marker: 0.25,
  /** Region counts as a black box above this share of black pixels... */
  blackBox: 0.85,
  /** ...unless the background itself is mostly black. */
  referenceBlack: 0.5,
  /** Region matches the background at or below this mean difference. */
  match: 10
} as const

export interface VerdictInput {
  markerShown: boolean
  markerRatio: number
  blackRatio: number
  referenceBlackRatio: number
  meanAbsDiff: number
}

export function captureVerdict(input: VerdictInput): { verdict: CaptureVerdict; reason: string } {
  if (input.markerShown && input.markerRatio > THRESHOLDS.marker) {
    return {
      verdict: 'fail',
      reason: 'The overlay is visible in the screen capture. Content protection is not working.'
    }
  }
  if (
    input.blackRatio > THRESHOLDS.blackBox &&
    input.referenceBlackRatio < THRESHOLDS.referenceBlack
  ) {
    return {
      verdict: 'fail',
      reason:
        'The overlay shows up as a black box. This Windows version hides its content but not the window.'
    }
  }
  if (input.meanAbsDiff <= THRESHOLDS.match) {
    return {
      verdict: 'pass',
      reason: 'The overlay is invisible: its area in the capture matches the background.'
    }
  }
  if (!input.markerShown) {
    return {
      verdict: 'fail',
      reason: 'The overlay is visible in the screen capture (stealth mode is off).'
    }
  }
  return {
    verdict: 'inconclusive',
    reason:
      'The overlay did not show up, but the background changed between the two captures ' +
      '(for example a video playing). Pause anything moving behind the overlay and try again.'
  }
}
