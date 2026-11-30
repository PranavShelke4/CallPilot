/**
 * Teleprompter scroll speed in pixels per second for `wpm`, from how tall the text is and how
 * many words it has (so ~150 wpm reads at speaking pace whatever the font size).
 */
export function scrollSpeed(wpm: number, scrollHeight: number, words: number): number {
  if (words <= 0 || scrollHeight <= 0) return 0
  return (wpm / 60) * (scrollHeight / words)
}
