/**
 * "Launch at startup": registers CallPilot with the OS login items.
 *
 * When started that way it gets STARTUP_ARG and opens quietly in the tray with the
 * overlay hidden. Only the installed app registers itself: from source, process.execPath
 * is the bare electron.exe, which would start an empty Electron at sign-in.
 */
import { app } from 'electron'
import { createLogger } from './logger'

const log = createLogger('startup')

export const STARTUP_ARG = '--launched-at-startup'

export function launchedAtStartup(): boolean {
  return process.argv.includes(STARTUP_ARG)
}

/** Returns false when skipped (running from source). */
export function applyLaunchAtStartup(enabled: boolean): boolean {
  if (!app.isPackaged) {
    log.info(
      `Launch at startup ${enabled ? 'on' : 'off'} (saved; only applies to the installed app)`
    )
    return false
  }
  app.setLoginItemSettings({ openAtLogin: enabled, args: [STARTUP_ARG] })
  log.info(`Launch at startup ${enabled ? 'on' : 'off'}`)
  return true
}
