export const APP_NAME = 'CallPilot'

/** Name of the object the preload script exposes on `window`. */
export const BRIDGE_KEY = 'callpilot'

export const OVERLAY_WINDOW = {
  defaultWidth: 760,
  defaultHeight: 560,
  /** Small enough to collapse to the top bar only. */
  minWidth: 560,
  minHeight: 64,
  /** Distance from the top of the display's work area when placed by default (top centre). */
  topMargin: 24,
  /** Pixels moved per Ctrl+Arrow press. */
  moveStep: 40,
  minOpacity: 0.3,
  maxOpacity: 1,
  opacityStep: 0.1,
  /** Height of the overlay drag bar in DIP: 1px window inset + 36px bar (h-9). */
  /** Top bar (56 px) plus the 1 px inset: captures the mouse in click-through mode. */
  dragBarHeight: 58,
  /** Window height when collapsed to the top bar (the window's minimum). */
  collapsedHeight: 64,
  /** Pop-out height as a share of the screen. */
  tallFraction: 0.7
} as const

/** How long the overlay's shortcut toast stays fully visible. */
export const TOAST_DURATION_MS = 1200

export const SETTINGS_WINDOW = {
  width: 980,
  height: 720,
  minWidth: 600,
  minHeight: 420
} as const
