import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow, WebPreferences } from 'electron'

export type PageName =
  'overlay' | 'settings' | 'audio' | 'select' | 'home' | 'wizard' | 'report' | 'meeting'

const RENDERER_DIR = join(__dirname, '../renderer')
const PRELOAD_PATH = join(__dirname, '../preload/index.js')

/** Locked-down webPreferences shared by every window. Do not loosen these. */
export function secureWebPreferences(): WebPreferences {
  return {
    preload: PRELOAD_PATH,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false
  }
}

/** The URL a page loads from: the Vite dev server in dev, the built files in production. */
function pageUrl(page: PageName): string {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (devServer) return `${devServer}/${page}.html`
  return pathToFileURL(join(RENDERER_DIR, `${page}.html`)).toString()
}

/** URL prefixes the app's own pages load from. Used to check IPC senders and navigation. */
export function trustedOrigins(): string[] {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  const fileRoot = pathToFileURL(RENDERER_DIR).toString()
  return devServer ? [devServer, fileRoot] : [fileRoot]
}

/** Which of the app's pages a URL belongs to, or null for anything else. */
export function pageOf(url: string | undefined): PageName | null {
  if (!url || !trustedOrigins().some((origin) => url.startsWith(origin))) return null
  const match = /\/(overlay|settings|audio|select|home|wizard|report|meeting)\.html(?:[?#]|$)/.exec(
    url
  )
  return (match?.[1] as PageName | undefined) ?? null
}

export function loadPage(
  win: BrowserWindow,
  page: PageName,
  query: Record<string, string> = {}
): void {
  const search = new URLSearchParams(query).toString()
  void win.loadURL(search ? `${pageUrl(page)}?${search}` : pageUrl(page))
}
