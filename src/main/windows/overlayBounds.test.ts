import { describe, expect, it } from 'vitest'
import {
  adjacentDisplay,
  clampToWorkArea,
  defaultBounds,
  displayKey,
  ensureOnScreen,
  moveRectToDisplay,
  rememberBounds,
  resolveInitialBounds,
  type DisplayLike,
  type OverlaySizing,
  type OverlayWindowState
} from './overlayBounds'

const sizing: OverlaySizing = {
  defaultSize: { width: 520, height: 420 },
  minSize: { width: 380, height: 120 },
  topMargin: 40
}

const primary: DisplayLike = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 } // taskbar at the bottom
}

const secondary: DisplayLike = {
  id: 2,
  bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
  workArea: { x: 1920, y: 0, width: 2560, height: 1400 }
}

const empty: OverlayWindowState = { byDisplay: {} }

describe('defaultBounds', () => {
  it('places the overlay top-center, 40px from the top', () => {
    expect(defaultBounds(primary.workArea, sizing)).toEqual({
      x: 700,
      y: 40,
      width: 520,
      height: 420
    })
  })

  it('respects the work area offset of a secondary display', () => {
    expect(defaultBounds(secondary.workArea, sizing)).toMatchObject({ x: 1920 + 1020, y: 40 })
  })
})

describe('clampToWorkArea', () => {
  it('pulls an off-screen window back inside', () => {
    const r = clampToWorkArea({ x: 5000, y: -300, width: 520, height: 420 }, primary.workArea, {
      width: 380,
      height: 120
    })
    expect(r).toEqual({ x: 1400, y: 0, width: 520, height: 420 })
  })

  it('enforces the minimum size', () => {
    const r = clampToWorkArea({ x: 10, y: 10, width: 100, height: 50 }, primary.workArea, {
      width: 380,
      height: 120
    })
    expect(r).toMatchObject({ width: 380, height: 120 })
  })

  it('never exceeds the work area', () => {
    const r = clampToWorkArea({ x: 0, y: 0, width: 4000, height: 4000 }, primary.workArea, {
      width: 380,
      height: 120
    })
    expect(r).toEqual({ x: 0, y: 0, width: 1920, height: 1040 })
  })
})

describe('resolveInitialBounds', () => {
  it('uses the default position when nothing is saved', () => {
    expect(resolveInitialBounds([primary, secondary], primary, empty, sizing)).toEqual(
      defaultBounds(primary.workArea, sizing)
    )
  })

  it('restores the last display when it is still connected', () => {
    const saved = { x: 2500, y: 200, width: 600, height: 500 }
    const state = rememberBounds(empty, secondary, saved)
    expect(resolveInitialBounds([primary, secondary], primary, state, sizing)).toEqual(saved)
  })

  it('falls back to the primary display when the last display is gone', () => {
    const onPrimary = { x: 100, y: 100, width: 450, height: 300 }
    let state = rememberBounds(empty, primary, onPrimary)
    state = rememberBounds(state, secondary, { x: 2500, y: 200, width: 600, height: 500 })

    expect(resolveInitialBounds([primary], primary, state, sizing)).toEqual(onPrimary)
  })

  it('treats a resolution change as a different display', () => {
    const state = rememberBounds(empty, primary, { x: 1500, y: 900, width: 400, height: 130 })
    const smaller: DisplayLike = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 680 }
    }
    expect(displayKey(smaller)).not.toBe(displayKey(primary))
    expect(resolveInitialBounds([smaller], smaller, state, sizing)).toEqual(
      defaultBounds(smaller.workArea, sizing)
    )
  })
})

describe('adjacentDisplay', () => {
  const left: DisplayLike = {
    id: 3,
    bounds: { x: -1280, y: 0, width: 1280, height: 1024 },
    workArea: { x: -1280, y: 0, width: 1280, height: 984 }
  }
  const all = [secondary, primary, left] // deliberately unsorted

  it('steps left-to-right and wraps around', () => {
    expect(adjacentDisplay(all, primary, 1)?.id).toBe(secondary.id)
    expect(adjacentDisplay(all, secondary, 1)?.id).toBe(left.id)
    expect(adjacentDisplay(all, primary, -1)?.id).toBe(left.id)
    expect(adjacentDisplay(all, left, -1)?.id).toBe(secondary.id)
  })

  it('returns null with a single display', () => {
    expect(adjacentDisplay([primary], primary, 1)).toBeNull()
  })
})

describe('moveRectToDisplay', () => {
  it('keeps top-center at top-center on the new display', () => {
    const topCenter = defaultBounds(primary.workArea, sizing)
    expect(moveRectToDisplay(topCenter, primary, secondary, sizing.minSize)).toEqual({
      x: 1920 + 1020,
      y: Math.round((40 / (1040 - 420)) * (1400 - 420)),
      width: 520,
      height: 420
    })
  })

  it('shrinks to fit a smaller work area', () => {
    const big = { x: 1920, y: 0, width: 2400, height: 1300 }
    const r = moveRectToDisplay(big, secondary, primary, sizing.minSize)
    expect(r).toEqual({ x: 0, y: 0, width: 1920, height: 1040 })
  })
})

describe('ensureOnScreen', () => {
  it('leaves a visible overlay where it is', () => {
    const rect = { x: 100, y: 100, width: 520, height: 420 }
    expect(ensureOnScreen(rect, [primary], primary, empty, sizing)).toEqual({
      bounds: rect,
      display: primary,
      relocated: false
    })
  })

  it('moves the overlay to the primary default when its monitor is gone', () => {
    const onUnplugged = { x: 2500, y: 200, width: 520, height: 420 }
    const result = ensureOnScreen(onUnplugged, [primary], primary, empty, sizing)
    expect(result.relocated).toBe(true)
    expect(result.bounds).toEqual(defaultBounds(primary.workArea, sizing))
  })

  it('uses the saved primary position when there is one', () => {
    const saved = { x: 50, y: 60, width: 500, height: 300 }
    const state = rememberBounds(empty, primary, saved)
    const result = ensureOnScreen(
      { x: 3000, y: 0, width: 500, height: 300 },
      [primary],
      primary,
      state,
      sizing
    )
    expect(result.bounds).toEqual(saved)
  })

  it('pulls a partly off-screen overlay back inside its display', () => {
    const rect = { x: 1500, y: 800, width: 520, height: 420 } // center (1760, 1010) still on primary
    expect(ensureOnScreen(rect, [primary], primary, empty, sizing).bounds).toEqual({
      x: 1400,
      y: 620,
      width: 520,
      height: 420
    })
  })
})
