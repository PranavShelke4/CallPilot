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
