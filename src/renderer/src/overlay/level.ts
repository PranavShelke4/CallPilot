/** Maps a linear RMS level to lit bars on the overlay level meter. */

export const BARS = 5
/** dBFS range mapped onto the bars: speech sits roughly in -40..-10 dBFS. */
const FLOOR_DB = -50
const CEIL_DB = -10

export function levelToBars(rms: number): number {
  if (rms <= 0) return 0
  const db = 20 * Math.log10(rms)
  const t = (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)
  return Math.max(0, Math.min(BARS, Math.round(t * BARS)))
}
