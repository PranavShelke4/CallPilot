/**
 * Keycap labels for a shortcut string: "CommandOrControl+Shift+Enter" -> ["Ctrl", "⇧", "↵"]
 * on Windows, ["⌘", "⇧", "↵"] on macOS. Also accepts already-split text ("Ctrl ⇧ ↵").
 */
export type KeyPlatform = 'win32' | 'darwin' | 'linux' | 'other'

const COMMON: Record<string, string> = {
  shift: '⇧',
  enter: '↵',
  return: '↵',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  backspace: '⌫',
  delete: 'Del',
  escape: 'Esc',
  esc: 'Esc',
  tab: '⇥',
  space: 'Space',
  plus: '+',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  printscreen: 'PrtSc'
}

const MAC: Record<string, string> = {
  commandorcontrol: '⌘',
  cmdorctrl: '⌘',
  command: '⌘',
  cmd: '⌘',
  meta: '⌘',
  super: '⌘',
  ctrl: '⌃',
  control: '⌃',
  alt: '⌥',
  option: '⌥'
}

const OTHER: Record<string, string> = {
  commandorcontrol: 'Ctrl',
  cmdorctrl: 'Ctrl',
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  super: 'Win',
  meta: 'Win',
  command: 'Win',
  cmd: 'Win'
}

export function keyCapLabels(shortcut: string, platform: KeyPlatform = 'win32'): string[] {
  const text = shortcut.trim()
  if (!text) return []
  // "Ctrl++" is Ctrl and the plus key.
  const parts = text.includes('+')
    ? text.endsWith('++')
      ? [...text.slice(0, -2).split('+'), 'Plus']
      : text.split('+')
    : text.split(/\s+/)
  const names = platform === 'darwin' ? MAC : OTHER
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const k = p.toLowerCase()
      return names[k] ?? COMMON[k] ?? (p.length === 1 ? p.toUpperCase() : p)
    })
}
