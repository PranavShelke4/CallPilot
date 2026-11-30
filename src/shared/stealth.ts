/** Types for the Stealth Test page (settings window). */

export type CaptureExclusionKind = 'supported' | 'black-box' | 'unknown' | 'not-windows'

export interface StealthInfo {
  platform: string
  /** os.release(), e.g. "10.0.26300". */
  osRelease: string
  /** Windows build number, or null when not on Windows or unreadable. */
  windowsBuild: number | null
  /** Whether setContentProtection can fully exclude the overlay from capture. */
  captureExclusion: CaptureExclusionKind
  stealthMode: boolean
  stealthUnlocked: boolean
  /** Listening right now (stealth is locked on unless unlocked). */
  sessionLive: boolean
  /** Whether content protection is on right now. */
  stealthActive: boolean
  overlayVisible: boolean
}

export type CaptureVerdict = 'pass' | 'fail' | 'inconclusive'

export interface CaptureTestResult {
  verdict: CaptureVerdict
  /** One-sentence explanation shown to the user. */
  reason: string
  /** Whether the overlay showed the magenta marker (only when stealth mode is on). */
  markerShown: boolean
  /** JPEG data URLs of the screen captures, downscaled for display. */
  referenceImage: string
  testImage: string
  /** Where the overlay sits in the images, as fractions (0..1) of image width/height. */
  overlayRegion: { x: number; y: number; width: number; height: number }
  stats: {
    /** Mean absolute per-channel difference (0-255) of the region between the two captures. */
    meanAbsDiff: number
    /** Share of region pixels that are the magenta marker in the test capture. */
    markerRatio: number
    /** Share of region pixels that are (near) black in the test / reference capture. */
    blackRatio: number
    referenceBlackRatio: number
  }
  displayLabel: string
}

/**
 * Stealth lock: during a live session (listening) the overlay stays hidden from capture, unless
 * the user has unlocked it in Settings ("Allow turning stealth off during a session").
 */
export interface StealthState {
  stealthMode: boolean
  stealthUnlocked: boolean
}

/** Whether content protection should be on right now. */
export function effectiveStealth(settings: StealthState, live: boolean): boolean {
  return settings.stealthMode || (live && !settings.stealthUnlocked)
}

export const STEALTH_LOCKED_MESSAGE =
  'Stealth mode is locked on during a live session. To turn it off, first allow it in Settings > General.'

/** An error message if `patch` would turn stealth off while it's locked, else null. */
export function stealthLockError(
  patch: { stealthMode?: boolean | undefined; stealthUnlocked?: boolean | undefined },
  current: StealthState,
  live: boolean
): string | null {
  if (patch.stealthMode !== false || !live) return null
  const unlocked = patch.stealthUnlocked ?? current.stealthUnlocked
  return unlocked ? null : STEALTH_LOCKED_MESSAGE
}
