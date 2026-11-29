/**
 * Pure positioning logic for the overlay window (no Electron imports, so it is unit-testable).
 *
 * Bounds are remembered per monitor. A monitor is keyed by its id plus resolution, so a
 * resolution change on the same monitor starts fresh instead of restoring a bad position.
 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface DisplayLike {
  id: number
  bounds: Rect
  workArea: Rect
}

export interface Size {
  width: number
  height: number
}

export interface OverlayWindowState {
  /** Display the overlay was last on. */
  lastDisplayKey?: string | undefined
  /** Last bounds per display key. */
  byDisplay: Record<string, Rect>
}

export interface OverlaySizing {
  defaultSize: Size
  minSize: Size
  topMargin: number
}

export function displayKey(display: DisplayLike): string {
  return `${display.id}:${display.bounds.width}x${display.bounds.height}`
}

/** Top-center of the work area, `topMargin` px from the top. */
export function defaultBounds(workArea: Rect, sizing: OverlaySizing): Rect {
  const width = Math.min(sizing.defaultSize.width, workArea.width)
  const height = Math.min(sizing.defaultSize.height, workArea.height)
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + sizing.topMargin,
    width,
    height
  }
}

/** Keeps the window at least its minimum size and fully inside the work area. */
export function clampToWorkArea(rect: Rect, workArea: Rect, minSize: Size): Rect {
  const width = Math.min(Math.max(rect.width, minSize.width), workArea.width)
  const height = Math.min(Math.max(rect.height, minSize.height), workArea.height)
  const maxX = workArea.x + workArea.width - width
  const maxY = workArea.y + workArea.height - height
  return {
    x: Math.round(Math.min(Math.max(rect.x, workArea.x), maxX)),
    y: Math.round(Math.min(Math.max(rect.y, workArea.y), maxY)),
    width: Math.round(width),
    height: Math.round(height)
  }
}

/**
 * Where to open the overlay:
 *   1. the saved bounds on the display it was last on, if that display is still connected
 *   2. otherwise the saved bounds for the primary display
 *   3. otherwise the default top-center position on the primary display
 */
export function resolveInitialBounds(
  displays: readonly DisplayLike[],
  primary: DisplayLike,
  state: OverlayWindowState,
  sizing: OverlaySizing
): Rect {
  const last = state.lastDisplayKey
    ? displays.find((d) => displayKey(d) === state.lastDisplayKey)
    : undefined
  const lastSaved = last ? state.byDisplay[displayKey(last)] : undefined
  if (last && lastSaved) return clampToWorkArea(lastSaved, last.workArea, sizing.minSize)

  const primarySaved = state.byDisplay[displayKey(primary)]
  if (primarySaved) return clampToWorkArea(primarySaved, primary.workArea, sizing.minSize)

  return defaultBounds(primary.workArea, sizing)
}

/** Returns the new state after the overlay moved or resized on `display`. */
export function rememberBounds(
  state: OverlayWindowState,
  display: DisplayLike,
  bounds: Rect
): OverlayWindowState {
  const key = displayKey(display)
  return { lastDisplayKey: key, byDisplay: { ...state.byDisplay, [key]: { ...bounds } } }
}

function contains(area: Rect, x: number, y: number): boolean {
  return x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height
}

/** Displays in left-to-right (then top-to-bottom) order, for previous/next navigation. */
export function sortDisplays<D extends DisplayLike>(displays: readonly D[]): D[] {
  return [...displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
}

/** The display before/after `current` in left-to-right order, wrapping around. */
export function adjacentDisplay<D extends DisplayLike>(
  displays: readonly D[],
  current: DisplayLike,
  direction: 1 | -1
): D | null {
  const sorted = sortDisplays(displays)
  if (sorted.length < 2) return null
  const index = sorted.findIndex((d) => d.id === current.id)
  const from = index === -1 ? 0 : index
  return sorted[(from + direction + sorted.length) % sorted.length] ?? null
}

/**
 * Moves `rect` from one display to another, keeping its relative position within the
 * work area (top-center stays top-center) and its size, clamped to the new work area.
 */
export function moveRectToDisplay(
  rect: Rect,
  from: DisplayLike,
  to: DisplayLike,
  minSize: Size
): Rect {
  const relative = (offset: number, fromSpan: number, toSpan: number, size: number) => {
    const free = fromSpan - size
    const ratio = free > 0 ? offset / free : 0
    return Math.round(ratio * Math.max(0, toSpan - size))
  }
  const width = Math.min(rect.width, to.workArea.width)
  const height = Math.min(rect.height, to.workArea.height)
  const moved: Rect = {
    x:
      to.workArea.x +
      relative(rect.x - from.workArea.x, from.workArea.width, to.workArea.width, width),
    y:
      to.workArea.y +
      relative(rect.y - from.workArea.y, from.workArea.height, to.workArea.height, height),
    width,
    height
  }
  return clampToWorkArea(moved, to.workArea, minSize)
}

/**
 * After a display change (monitor unplugged, resolution or taskbar change): if the
 * overlay's center is still on a display, keep it there, clamped to that work area.
 * Otherwise put it back on the primary display (its saved spot there, or the default).
 */
export function ensureOnScreen(
  rect: Rect,
  displays: readonly DisplayLike[],
  primary: DisplayLike,
  state: OverlayWindowState,
  sizing: OverlaySizing
): { bounds: Rect; display: DisplayLike; relocated: boolean } {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const host = displays.find((d) => contains(d.workArea, cx, cy))
  if (host) {
    return {
      bounds: clampToWorkArea(rect, host.workArea, sizing.minSize),
      display: host,
      relocated: false
    }
  }
  const saved = state.byDisplay[displayKey(primary)]
  const bounds = saved
    ? clampToWorkArea(saved, primary.workArea, sizing.minSize)
    : defaultBounds(primary.workArea, sizing)
  return { bounds, display: primary, relocated: true }
}
