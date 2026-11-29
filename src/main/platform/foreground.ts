/**
 * Remembers which app had keyboard focus before the overlay took it, and gives it back.
 *
 * Electron can't activate another app's window. `BrowserWindow.blur()` on Windows
 * activates the next window in z-order, which for a topmost overlay is often the
 * taskbar, not the meeting app. So on Windows this calls user32 directly through koffi
 * (prebuilt FFI, no native compilation). If koffi can't load, callers fall back to blur().
 */
import { createRequire } from 'node:module'
import type { BrowserWindow } from 'electron'
import { createLogger } from '../logger'

const log = createLogger('foreground')

interface User32 {
  getForegroundWindow: () => unknown
  setForegroundWindow: (hwnd: unknown) => boolean
  isWindow: (hwnd: unknown) => boolean
  address: (hwnd: unknown) => bigint
}

let user32: User32 | null | undefined
let previous: unknown = null

function loadUser32(): User32 | null {
  if (user32 !== undefined) return user32
  if (process.platform !== 'win32') return (user32 = null)
  try {
    const koffi = createRequire(__filename)('koffi') as typeof import('koffi')
    const lib = koffi.load('user32.dll')
    koffi.pointer('HWND', koffi.opaque())
    user32 = {
      getForegroundWindow: lib.func('HWND __stdcall GetForegroundWindow()'),
      setForegroundWindow: lib.func('bool __stdcall SetForegroundWindow(HWND hWnd)'),
      isWindow: lib.func('bool __stdcall IsWindow(HWND hWnd)'),
      address: (hwnd) => koffi.address(hwnd)
    }
  } catch (error) {
    log.warn('Could not load user32 via koffi; focus will not return to the previous app', error)
    user32 = null
  }
  return user32
}

function ownHandle(win: BrowserWindow): bigint {
  const buffer = win.getNativeWindowHandle()
  return buffer.length >= 8 ? buffer.readBigUInt64LE(0) : BigInt(buffer.readUInt32LE(0))
}

/** Call just before the overlay takes focus. Remembers the current foreground window. */
export function rememberForeground(win: BrowserWindow): void {
  const api = loadUser32()
  if (!api) return
  const hwnd = api.getForegroundWindow()
  previous = hwnd && api.address(hwnd) !== ownHandle(win) ? hwnd : null
}

/** Clears the remembered window without activating it (the user switched apps themselves). */
export function forgetForeground(): void {
  previous = null
}

/**
 * Re-activates the remembered window. Returns false if there was none or it is gone,
 * so the caller can fall back to blur().
 */
export function restoreForeground(): boolean {
  const api = loadUser32()
  const target = previous
  previous = null
  if (!api || !target || !api.isWindow(target)) return false
  return api.setForegroundWindow(target)
}
