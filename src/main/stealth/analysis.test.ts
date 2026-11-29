import { describe, expect, it } from 'vitest'
import {
  captureVerdict,
  meanAbsDiff,
  overlayRegionInImage,
  regionStats,
  type Bitmap,
  type PixelRect
} from './analysis'

type Rgb = [number, number, number]

function solid(width: number, height: number, [r, g, b]: Rgb): Bitmap {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = b // BGRA, like NativeImage.toBitmap() on Windows
    data[i + 1] = g
    data[i + 2] = r
    data[i + 3] = 255
  }
  return { data, width, height }
}

function paint(bitmap: Bitmap, rect: PixelRect, [r, g, b]: Rgb): Bitmap {
  const data = bitmap.data.slice()
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const o = (y * bitmap.width + x) * 4
      data[o] = b
      data[o + 1] = g
      data[o + 2] = r
    }
  }
  return { ...bitmap, data }
}

const MAGENTA: Rgb = [255, 0, 255]
const WALLPAPER: Rgb = [40, 90, 160]
const BLACK: Rgb = [0, 0, 0]

describe('overlayRegionInImage', () => {
  it('maps DIP bounds to pixels at 175% and insets the edges', () => {
    const region = overlayRegionInImage(
      { x: 563, y: 40, width: 520, height: 420 },
      { x: 0, y: 0, width: 1646, height: 1029 },
      { width: 2880, height: 1800 },
      0.1
    )
    // x: (563 + 52) * 2880/1646 = 1076.1, width: 416 * 1.7497 = 727.9
    expect(region).toEqual({ x: 1076, y: 143, width: 728, height: 588 })
  })

  it('handles a secondary display offset', () => {
    const region = overlayRegionInImage(
      { x: 2020, y: 100, width: 400, height: 200 },
      { x: 1920, y: 0, width: 1920, height: 1080 },
      { width: 1920, height: 1080 },
      0
    )
    expect(region).toEqual({ x: 100, y: 100, width: 400, height: 200 })
  })

  it('clamps a region that hangs off the image', () => {
    const region = overlayRegionInImage(
      { x: 1800, y: 1000, width: 400, height: 200 },
      { x: 0, y: 0, width: 1920, height: 1080 },
      { width: 1920, height: 1080 },
      0
    )
    expect(region).toEqual({ x: 1800, y: 1000, width: 120, height: 80 })
  })
})

describe('pixel stats', () => {
  const rect = { x: 10, y: 10, width: 40, height: 30 }

  it('detects the magenta marker regardless of BGRA/RGBA order', () => {
    const shot = paint(solid(64, 64, WALLPAPER), rect, MAGENTA)
    expect(regionStats(shot, rect).markerRatio).toBe(1)
    expect(regionStats(solid(64, 64, WALLPAPER), rect).markerRatio).toBe(0)
  })

  it('measures black and difference', () => {
    const reference = solid(64, 64, WALLPAPER)
    const blackBox = paint(reference, rect, BLACK)
    expect(regionStats(blackBox, rect).blackRatio).toBe(1)
    expect(meanAbsDiff(reference, reference, rect)).toBe(0)
    expect(meanAbsDiff(reference, blackBox, rect)).toBeCloseTo((40 + 90 + 160) / 3)
  })

  it('refuses captures of different sizes', () => {
    expect(() => meanAbsDiff(solid(10, 10, BLACK), solid(12, 10, BLACK), rect)).toThrow()
  })
})

describe('captureVerdict', () => {
  const invisible = {
    markerShown: true,
    markerRatio: 0,
    blackRatio: 0,
    referenceBlackRatio: 0,
    meanAbsDiff: 1.5
  }

  it('passes when the region matches the background', () => {
    expect(captureVerdict(invisible).verdict).toBe('pass')
  })

  it('fails when the marker is captured', () => {
    expect(captureVerdict({ ...invisible, markerRatio: 0.97, meanAbsDiff: 150 })).toMatchObject({
      verdict: 'fail',
      reason: expect.stringMatching(/visible/)
    })
  })

  it('fails on a black box over a non-black background', () => {
    expect(captureVerdict({ ...invisible, blackRatio: 0.99, meanAbsDiff: 96 })).toMatchObject({
      verdict: 'fail',
      reason: expect.stringMatching(/black box/)
    })
  })

  it('does not call a black background a black box', () => {
    const darkDesktop = {
      ...invisible,
      blackRatio: 0.99,
      referenceBlackRatio: 0.98,
      meanAbsDiff: 0.5
    }
    expect(captureVerdict(darkDesktop).verdict).toBe('pass')
  })

  it('is inconclusive when the background moved but no marker showed', () => {
    expect(captureVerdict({ ...invisible, meanAbsDiff: 40 }).verdict).toBe('inconclusive')
  })

  it('fails without a marker when the region changed (stealth mode off)', () => {
    expect(captureVerdict({ ...invisible, markerShown: false, meanAbsDiff: 40 })).toMatchObject({
      verdict: 'fail',
      reason: expect.stringMatching(/stealth mode is off/)
    })
  })

  it('end to end: protected overlay vs visible marker', () => {
    const region = { x: 8, y: 8, width: 48, height: 48 }
    const reference = solid(64, 64, WALLPAPER)
    const stats = (test: Bitmap) => {
      const s = regionStats(test, region)
      return {
        markerShown: true,
        markerRatio: s.markerRatio,
        blackRatio: s.blackRatio,
        referenceBlackRatio: regionStats(reference, region).blackRatio,
        meanAbsDiff: meanAbsDiff(reference, test, region)
      }
    }
    expect(captureVerdict(stats(solid(64, 64, WALLPAPER))).verdict).toBe('pass')
    expect(captureVerdict(stats(paint(reference, region, MAGENTA))).verdict).toBe('fail')
  })
})
