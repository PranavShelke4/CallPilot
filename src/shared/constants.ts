export const APP_NAME = 'CallPilot'

/** Name of the object the preload script exposes on `window`. */
export const BRIDGE_KEY = 'callpilot'

export const OVERLAY_WINDOW = {
  defaultWidth: 520,
  defaultHeight: 420,
  minWidth: 380,
  minHeight: 120,
  /** Distance from the top of the display's work area when placed by default. */
  topMargin: 40,
  /** Pixels moved per Ctrl+Arrow press. */
  moveStep: 40,
  minOpacity: 0.3,
  maxOpacity: 1,
  opacityStep: 0.1,
  /** Height of the overlay drag bar in DIP: 1px window inset + 36px bar (h-9). */
  dragBarHeight: 37
} as const

/** How long the overlay's shortcut toast stays fully visible. */
export const TOAST_DURATION_MS = 1200

export const SETTINGS_WINDOW = {
  width: 980,
  height: 720,
  minWidth: 600,
  minHeight: 420
} as const
