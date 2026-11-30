/**
 * CallPilot cloud in the app: "Use CallPilot cloud (account)" instead of "Use my own API keys"
 * (Settings > Account). Sign-in tokens are encrypted with safeStorage (DPAPI) in their own
 * file and only ever read in main.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, net, safeStorage, shell } from 'electron'
import type { AuthTokens } from '@shared/cloud'
import { IpcChannels } from '@shared/ipc'
import { sendEvent } from '../ipc/events'
import { createLogger } from '../logger'
import { getSettings } from '../settings'
import { CloudClient } from './client'

export { CloudError } from './client'

const log = createLogger('cloud')

const tokenFile = () => join(app.getPath('userData'), 'cloud-session.bin')

export const cloud = new CloudClient({
  fetch: (url, init) => net.fetch(url, init),
  settings: () => {
    const s = getSettings()
    return { mode: s.cloudMode, url: s.cloudUrl }
  },
  storage: {
    load() {
      try {
        if (!existsSync(tokenFile()) || !safeStorage.isEncryptionAvailable()) return null
        return JSON.parse(safeStorage.decryptString(readFileSync(tokenFile()))) as AuthTokens
      } catch {
        log.warn('The saved CallPilot sign-in could not be read; sign in again')
        return null
      }
    },
    save(tokens) {
      if (!safeStorage.isEncryptionAvailable())
        throw new Error('Encryption is not available on this system')
      writeFileSync(tokenFile(), safeStorage.encryptString(JSON.stringify(tokens)))
    },
    clear() {
      if (existsSync(tokenFile())) unlinkSync(tokenFile())
    }
  },
  openExternal: (url) => shell.openExternal(url),
  onState: (state) => {
    for (const win of BrowserWindow.getAllWindows())
      sendEvent(win.webContents, IpcChannels.events.CloudState, state)
  }
})

/** The protocol used by the browser sign-in to hand back to the app. */
export const DEEP_LINK_SCHEME = 'callpilot'

export function registerDeepLinkProtocol(): void {
  // In development Electron runs with a script path argument; Windows needs both to relaunch.
  const ok =
    process.defaultApp && process.argv[1]
      ? app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [
          join(process.cwd(), process.argv[1])
        ])
      : app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
  if (!ok) log.warn('Could not register the callpilot:// link handler')
}

/** A callpilot:// link among command-line arguments (Windows passes deep links that way). */
export function deepLinkFrom(argv: readonly string[]): string | null {
  return argv.find((a) => a.startsWith(`${DEEP_LINK_SCHEME}://`)) ?? null
}

export async function handleDeepLink(link: string): Promise<void> {
  try {
    if (await cloud.handleDeepLink(link)) log.info('Signed in to CallPilot cloud')
  } catch (error) {
    log.warn(`Sign-in link failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
