/**
 * Global shortcut definitions and the pure logic around them: accelerator parsing,
 * conflict detection, fallback resolution and key-event recording.
 *
 * No Electron imports, so main, renderer and tests can all use it.
 * Accelerator syntax: https://www.electronjs.org/docs/latest/api/accelerator
 */

export const SHORTCUT_ACTIONS = [
  'assist',
  'screenshot',
  'chat',
  'toggleOverlay',
  'answerPrev',
  'answerNext',
  'scrollAnswerUp',
  'scrollAnswerDown',
  'expandAnswer',
  'deeperAnswer',
  'clearLive',
  'clearAnswer',
  'toggleListening',
  'toggleMic',
  'toggleClickThrough',
  'queueScreenshot',
  'moveUp',
  'moveDown',
  'moveLeft',
  'moveRight',
  'opacityUp',
  'opacityDown',
  'panic',
  'prevDisplay',
  'nextDisplay',
  'copyAnswer'
] as const

export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number]

/** Accelerator per action. `null` means the user disabled it. */
export type ShortcutBindings = Record<ShortcutAction, string | null>
export type ShortcutBindingsPatch = { [A in ShortcutAction]?: string | null | undefined }

/** Windows defaults (CommandOrControl is Cmd on macOS). */
export const DEFAULT_SHORTCUTS: ShortcutBindings = {
  assist: 'CommandOrControl+Enter',
  screenshot: 'CommandOrControl+Shift+Enter',
  chat: 'CommandOrControl+Shift+Space',
  toggleOverlay: 'CommandOrControl+\\',
  answerPrev: 'CommandOrControl+Alt+Left',
  answerNext: 'CommandOrControl+Alt+Right',
  scrollAnswerUp: 'CommandOrControl+Alt+Up',
  scrollAnswerDown: 'CommandOrControl+Alt+Down',
  expandAnswer: 'CommandOrControl+Shift+E',
  deeperAnswer: 'CommandOrControl+Shift+D',
  clearLive: 'CommandOrControl+Shift+Backspace',
  clearAnswer: 'CommandOrControl+Alt+Backspace',
  toggleListening: 'CommandOrControl+Shift+L',
  toggleMic: 'CommandOrControl+Alt+M',
  toggleClickThrough: 'CommandOrControl+Shift+M',
  queueScreenshot: 'CommandOrControl+Shift+S',
  moveUp: 'CommandOrControl+Up',
  moveDown: 'CommandOrControl+Down',
  moveLeft: 'CommandOrControl+Left',
  moveRight: 'CommandOrControl+Right',
  opacityUp: 'CommandOrControl+Shift+Up',
  opacityDown: 'CommandOrControl+Shift+Down',
  panic: 'CommandOrControl+Shift+Q',
  // Off by default (the move shortcuts cross onto other monitors); can be set in Settings.
  prevDisplay: null,
  nextDisplay: null,
  copyAnswer: null
}

export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  assist: 'Answer now',
  screenshot: 'Screenshot + answer',
  chat: 'Chat (focus input)',
  toggleOverlay: 'Show / hide overlay',
  answerPrev: 'Previous answer',
  answerNext: 'Next answer',
  scrollAnswerUp: 'Scroll answer up',
  scrollAnswerDown: 'Scroll answer down',
  expandAnswer: 'Expand answer',
  deeperAnswer: 'Deeper answer',
  clearLive: 'Clear live transcript',
  clearAnswer: 'Clear answer',
  toggleListening: 'Start / pause listening',
  toggleMic: 'Mute / unmute mic',
  toggleClickThrough: 'Click-through',
  queueScreenshot: 'Add screenshot to queue',
  moveUp: 'Move overlay up',
  moveDown: 'Move overlay down',
  moveLeft: 'Move overlay left',
  moveRight: 'Move overlay right',
  opacityUp: 'Opacity up',
  opacityDown: 'Opacity down',
  panic: 'PANIC: hide everything and stop capture',
  prevDisplay: 'Move to previous display',
  nextDisplay: 'Move to next display',
  copyAnswer: 'Copy answer'
}

/** Payload of the `shortcut:action` event. `detail` is extra toast text, e.g. "70%". */
export interface ShortcutActionEvent {
  action: ShortcutAction
  detail?: string | undefined
}

export type ShortcutStatus =
  | { state: 'registered'; accelerator: string }
  /** The configured binding failed; a fallback accelerator was registered instead. */
  | { state: 'fallback'; accelerator: string; reason: string }
  | { state: 'failed'; reason: string }
  /** Same binding as an earlier action; this one was not registered. */
  | { state: 'conflict'; conflictsWith: ShortcutAction }
  | { state: 'disabled' }
  /** Temporarily unregistered while the user records a new binding. */
  | { state: 'suspended' }

export interface ShortcutsState {
  bindings: ShortcutBindings
  status: Record<ShortcutAction, ShortcutStatus>
  /** Registration of quick-action shortcuts, by action id (only actions with a shortcut). */
  quickActions?: Record<string, ShortcutStatus> | undefined
}

export type ShortcutPlatform = 'win32' | 'darwin' | 'linux' | 'other'

// ---------------------------------------------------------------------------
// Parsing and normalisation
// ---------------------------------------------------------------------------

type Modifier = 'Ctrl' | 'Alt' | 'Shift' | 'Super' | 'Cmd'
const MODIFIER_ORDER: readonly Modifier[] = ['Ctrl', 'Cmd', 'Alt', 'Shift', 'Super']

const KEY_ALIASES: Record<string, string> = {
  return: 'Enter',
  esc: 'Escape',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  del: 'Delete',
  ins: 'Insert',
  pgup: 'PageUp',
  pgdn: 'PageDown'
}

const NAMED_KEYS = [
  'Enter', 'Space', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'Escape', 'Up', 'Down', 'Left', 'Right', 'Plus', 'PrintScreen'
] // prettier-ignore
const NAMED_KEY_BY_LOWER = new Map(NAMED_KEYS.map((k) => [k.toLowerCase(), k]))
const PUNCTUATION = new Set(['\\', '/', ',', '.', ';', "'", '[', ']', '-', '=', '`'])

function modifierFor(token: string, platform: ShortcutPlatform): Modifier | null {
  switch (token.toLowerCase()) {
    case 'ctrl':
    case 'control':
      return 'Ctrl'
    case 'commandorcontrol':
    case 'cmdorctrl':
      return platform === 'darwin' ? 'Cmd' : 'Ctrl'
    case 'cmd':
    case 'command':
      return 'Cmd'
    case 'alt':
    case 'option':
    case 'altgr':
      return 'Alt'
    case 'shift':
      return 'Shift'
    case 'super':
    case 'meta':
      return 'Super'
    default:
      return null
  }
}

function normaliseKey(token: string): string | null {
  if (PUNCTUATION.has(token)) return token
  const lower = token.toLowerCase()
  const aliased = KEY_ALIASES[lower]
  if (aliased) return aliased
  const named = NAMED_KEY_BY_LOWER.get(lower)
  if (named) return named
  if (/^[a-z0-9]$/.test(lower)) return lower.toUpperCase()
  const fn = /^f([1-9]|1[0-9]|2[0-4])$/.exec(lower)
  if (fn) return `F${fn[1]}`
  return null
}

/**
 * Combos people use while typing or switching windows (word jumps and deletes, select by word,
 * copy/paste/undo, tab and window switching). A global shortcut on one of these would steal it
 * from every app, so they can't be bound. Canonical form (see parseAccelerator).
 */
export const TYPING_COMBOS: ReadonlySet<string> = new Set([
  // Word delete (Ctrl/Alt + Backspace/Delete) and word / line moves, with or without Shift
  // to select.
  ...['Backspace', 'Delete'].flatMap((k) => [`Ctrl+${k}`, `Cmd+${k}`, `Alt+${k}`]),
  // (Ctrl+arrows and Ctrl+Shift+Up/Down are allowed: they move the overlay and change its
  // opacity by default.)
  ...['Home', 'End'].flatMap((k) => [`Ctrl+${k}`, `Ctrl+Shift+${k}`, `Cmd+${k}`, `Cmd+Shift+${k}`]),
  'Ctrl+Shift+Left',
  'Ctrl+Shift+Right',
  'Cmd+Shift+Left',
  'Cmd+Shift+Right',
  ...['Left', 'Right', 'Up', 'Down'].flatMap((k) => [`Alt+${k}`, `Alt+Shift+${k}`]),
  ...['A', 'C', 'V', 'X', 'Z', 'Y', 'F', 'S', 'P', 'N', 'T', 'W', 'R', 'Tab'].flatMap((k) => [
    `Ctrl+${k}`,
    `Cmd+${k}`
  ]),
  'Ctrl+Shift+Z',
  'Cmd+Shift+Z',
  'Ctrl+Shift+Tab',
  'Alt+Tab',
  'Alt+F4',
  'Cmd+Tab',
  'Cmd+Q'
])

export type ParsedAccelerator =
  { ok: true; modifiers: Modifier[]; key: string; canonical: string } | { ok: false; error: string }

/**
 * Parses an accelerator into a canonical form ("Ctrl+Shift+S") so that equivalent
 * spellings ("CmdOrCtrl+shift+s") compare equal. Global shortcuts must include at
 * least one modifier other than Shift, so they don't swallow ordinary typing.
 */
export function parseAccelerator(
  accelerator: string,
  platform: ShortcutPlatform
): ParsedAccelerator {
  const trimmed = accelerator.trim()
  if (!trimmed) return { ok: false, error: 'Shortcut is empty' }

  // "Ctrl++" means Ctrl and the plus key; split keeps an empty trailing token for it.
  const tokens = trimmed.endsWith('++')
    ? [...trimmed.slice(0, -2).split('+'), 'Plus']
    : trimmed.split('+')
  if (tokens.some((t) => t === ''))
    return { ok: false, error: `Malformed shortcut "${accelerator}"` }

  const modifiers = new Set<Modifier>()
  let key: string | null = null
  for (const token of tokens) {
    const modifier = modifierFor(token, platform)
    if (modifier) {
      modifiers.add(modifier)
      continue
    }
    if (key !== null) return { ok: false, error: `"${accelerator}" has more than one key` }
    key = normaliseKey(token)
    if (key === null) return { ok: false, error: `Unsupported key "${token}"` }
  }

  if (key === null) return { ok: false, error: `"${accelerator}" has no key, only modifiers` }
  const ordered = MODIFIER_ORDER.filter((m) => modifiers.has(m))
  if (!ordered.some((m) => m !== 'Shift')) {
    return { ok: false, error: 'Global shortcuts need Ctrl, Alt, Cmd or Super' }
  }
  const canonical = [...ordered, key].join('+')
  if (TYPING_COMBOS.has(canonical)) {
    return {
      ok: false,
      error: `${canonical} is used while typing (editing text or switching apps); pick another`
    }
  }
  return { ok: true, modifiers: ordered, key, canonical }
}

/** Human-readable form for the UI, e.g. "Ctrl+Shift+S". */
export function formatAccelerator(accelerator: string, platform: ShortcutPlatform): string {
  const parsed = parseAccelerator(accelerator, platform)
  return parsed.ok ? parsed.canonical : accelerator
}

// ---------------------------------------------------------------------------
// Conflicts
// ---------------------------------------------------------------------------

export interface BindingConflict {
  action: ShortcutAction
  conflictsWith: ShortcutAction
  accelerator: string
}

/** Pairs of actions bound to the same shortcut (the later action is reported). */
export function findConflicts(
  bindings: ShortcutBindings,
  platform: ShortcutPlatform
): BindingConflict[] {
  const owner = new Map<string, ShortcutAction>()
  const conflicts: BindingConflict[] = []
  for (const action of SHORTCUT_ACTIONS) {
    const accelerator = bindings[action]
    if (accelerator === null) continue
    const parsed = parseAccelerator(accelerator, platform)
    if (!parsed.ok) continue
    const existing = owner.get(parsed.canonical)
    if (existing) conflicts.push({ action, conflictsWith: existing, accelerator: parsed.canonical })
    else owner.set(parsed.canonical, action)
  }
  return conflicts
}

/** Validates a user change before it is saved. Returns an error message, or null if OK. */
export function validateBindings(
  bindings: ShortcutBindings,
  platform: ShortcutPlatform
): string | null {
  for (const action of SHORTCUT_ACTIONS) {
    const accelerator = bindings[action]
    if (accelerator === null) continue
    const parsed = parseAccelerator(accelerator, platform)
    if (!parsed.ok) return `${SHORTCUT_LABELS[action]}: ${parsed.error}`
  }
  const [conflict] = findConflicts(bindings, platform)
  if (conflict) {
    return (
      `${conflict.accelerator} is already used by "${SHORTCUT_LABELS[conflict.conflictsWith]}". ` +
      `Change that one first, or pick another shortcut for "${SHORTCUT_LABELS[conflict.action]}".`
    )
  }
  return null
}

// ---------------------------------------------------------------------------
// Registration with fallbacks
// ---------------------------------------------------------------------------

/** Adds Alt to an accelerator, e.g. Ctrl+Enter -> Ctrl+Alt+Enter. Null if it already has Alt. */
export function withAlt(accelerator: string, platform: ShortcutPlatform): string | null {
  const parsed = parseAccelerator(accelerator, platform)
  if (!parsed.ok || parsed.modifiers.includes('Alt')) return null
  const modifiers = MODIFIER_ORDER.filter((m) => m === 'Alt' || parsed.modifiers.includes(m))
  return [...modifiers, parsed.key].join('+')
}

/**
 * Registers every binding through `tryRegister` and reports what happened.
 *
 * Per action, in order:
 *   - disabled (null) -> skipped
 *   - same shortcut as an earlier action -> 'conflict', not registered
 *   - otherwise try the configured shortcut, then the action's default, then the
 *     default with Alt added. The first that registers wins ('registered' or 'fallback').
 *     Fallbacks never take a shortcut configured for another action.
 *   - nothing registered -> 'failed'
 *
 * `tryRegister` returns false (or throws) when the OS or another app owns the shortcut.
 */
export function resolveRegistrations(
  bindings: ShortcutBindings,
  platform: ShortcutPlatform,
  tryRegister: (action: ShortcutAction, accelerator: string) => boolean,
  defaults: ShortcutBindings = DEFAULT_SHORTCUTS
): Record<ShortcutAction, ShortcutStatus> {
  const status = {} as Record<ShortcutAction, ShortcutStatus>
  const conflicts = new Map(findConflicts(bindings, platform).map((c) => [c.action, c]))

  // Shortcuts configured for some action. A fallback must not steal one of these.
  const reserved = new Set<string>()
  for (const action of SHORTCUT_ACTIONS) {
    const accelerator = bindings[action]
    const parsed = accelerator === null ? null : parseAccelerator(accelerator, platform)
    if (parsed?.ok) reserved.add(parsed.canonical)
  }
  const taken = new Set<string>()

  const attempt = (action: ShortcutAction, canonical: string): boolean => {
    if (taken.has(canonical)) return false
    let ok: boolean
    try {
      ok = tryRegister(action, canonical)
    } catch {
      ok = false
    }
    if (ok) taken.add(canonical)
    return ok
  }

  for (const action of SHORTCUT_ACTIONS) {
    const configured = bindings[action]
    if (configured === null) {
      status[action] = { state: 'disabled' }
      continue
    }
    const conflict = conflicts.get(action)
    if (conflict) {
      status[action] = { state: 'conflict', conflictsWith: conflict.conflictsWith }
      continue
    }

    const primary = parseAccelerator(configured, platform)
    let reason: string
    if (primary.ok) {
      if (attempt(action, primary.canonical)) {
        status[action] = { state: 'registered', accelerator: primary.canonical }
        continue
      }
      reason = `${primary.canonical} is in use by another app or the system`
    } else {
      reason = primary.error
    }

    const candidates: string[] = []
    const fallbackDefault = defaults[action]
    if (fallbackDefault !== null) {
      candidates.push(fallbackDefault)
      const alt = withAlt(fallbackDefault, platform)
      if (alt) candidates.push(alt)
    }

    let registered: string | null = null
    for (const candidate of candidates) {
      const parsed = parseAccelerator(candidate, platform)
      if (!parsed.ok) continue
      if (primary.ok && parsed.canonical === primary.canonical) continue
      if (reserved.has(parsed.canonical)) continue
      if (attempt(action, parsed.canonical)) {
        registered = parsed.canonical
        break
      }
    }

    status[action] = registered
      ? { state: 'fallback', accelerator: registered, reason }
      : { state: 'failed', reason }
  }
  return status
}

// ---------------------------------------------------------------------------
// Recording from keyboard events (settings UI)
// ---------------------------------------------------------------------------

export interface KeyEventLike {
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

const CODE_TO_KEY: Record<string, string> = {
  Enter: 'Enter', NumpadEnter: 'Enter', Space: 'Space', Tab: 'Tab', Backspace: 'Backspace',
  Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp',
  PageDown: 'PageDown', Escape: 'Escape', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left',
  ArrowRight: 'Right', Backslash: '\\', IntlBackslash: '\\', Slash: '/', Comma: ',',
  Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-',
  Equal: '=', Backquote: '`', PrintScreen: 'PrintScreen'
} // prettier-ignore

/**
 * Builds an accelerator from a keydown event, using `event.code` so it works the same on
 * any keyboard layout. Returns null while only modifiers are held.
 */
export function acceleratorFromKeyEvent(
  event: KeyEventLike,
  platform: ShortcutPlatform
): string | null {
  let key: string | undefined = CODE_TO_KEY[event.code]
  if (!key) {
    const letter = /^Key([A-Z])$/.exec(event.code)
    const digit = /^(?:Digit|Numpad)([0-9])$/.exec(event.code)
    const fn = /^F([1-9]|1[0-9]|2[0-4])$/.exec(event.code)
    key = letter?.[1] ?? digit?.[1] ?? (fn ? `F${fn[1]}` : undefined)
  }
  if (!key) return null

  const parts: string[] = []
  const primary = platform === 'darwin' ? event.metaKey : event.ctrlKey
  if (primary) parts.push('CommandOrControl')
  if (platform === 'darwin' && event.ctrlKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  if (platform !== 'darwin' && event.metaKey) parts.push('Super')
  parts.push(key)
  return parts.join('+')
}
