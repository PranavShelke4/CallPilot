/**
 * Splits streaming markdown into top-level blocks (paragraphs, lists, code fences...), so the
 * answer panel parses each finished block once and re-parses only the last, still-growing one.
 *
 * A block ends at a blank line outside a code fence. Consecutive list items and blank lines
 * inside a fence stay in one block. Every block except the last is final: later tokens can only
 * change the last one.
 */
export function splitBlocks(text: string): string[] {
  const lines = text.split('\n')
  const blocks: string[] = []
  let current: string[] = []
  let fence: string | null = null

  const flush = () => {
    if (current.some((l) => l.trim())) blocks.push(current.join('\n'))
    current = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      current.push(line)
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null
      continue
    }
    if (marker) {
      // A fence starts its own block.
      flush()
      fence = marker
      current.push(line)
      continue
    }
    if (!line.trim()) {
      // A blank line between list items keeps the list together.
      const next = lines.slice(i + 1).find((l) => l.trim())
      if (next && isListItem(next) && current.some(isListItem)) {
        current.push(line)
        continue
      }
      flush()
      continue
    }
    current.push(line)
  }
  flush()
  return blocks
}

function isListItem(line: string): boolean {
  return /^\s*([-*+]|\d+[.)])\s/.test(line)
}
