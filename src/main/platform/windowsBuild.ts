/**
 * Windows 10 2004 (build 19041) added WDA_EXCLUDEFROMCAPTURE, which Electron's
 * setContentProtection(true) uses to hide a window from screen capture entirely.
 * Older builds fall back to WDA_MONITOR, which shows the window as a black box.
 */
export const CAPTURE_EXCLUSION_MIN_BUILD = 19041

/** Parses the build number from `os.release()` on Windows, e.g. "10.0.26300" -> 26300. */
export function parseWindowsBuild(release: string): number | null {
  const build = Number(release.split('.')[2])
  return Number.isInteger(build) && build > 0 ? build : null
}

export type CaptureExclusionSupport =
  | { kind: 'supported'; build: number }
  | { kind: 'black-box'; build: number }
  | { kind: 'unknown'; release: string }
  | { kind: 'not-windows' }

export function captureExclusionSupport(
  platform: NodeJS.Platform,
  release: string
): CaptureExclusionSupport {
  if (platform !== 'win32') return { kind: 'not-windows' }
  const build = parseWindowsBuild(release)
  if (build === null) return { kind: 'unknown', release }
  return build >= CAPTURE_EXCLUSION_MIN_BUILD
    ? { kind: 'supported', build }
    : { kind: 'black-box', build }
}
