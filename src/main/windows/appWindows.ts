/**
 * The app's normal windows: Home (sessions hub), the session wizard and the session report.
 * One of each; opening one that exists focuses it (and loads the requested session).
 */
import { BrowserWindow } from 'electron'
import { APP_NAME } from '@shared/constants'
import { loadPage, secureWebPreferences, type PageName } from './common'

const windows = new Map<PageName, BrowserWindow>()

function openPage(
  page: PageName,
  options: { width: number; height: number; minWidth: number; minHeight: number; title: string },
  query: Record<string, string> = {}
): BrowserWindow {
  const existing = windows.get(page)
  if (existing && !existing.isDestroyed()) {
    if (Object.keys(query).length) loadPage(existing, page, query)
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return existing
  }
  const win = new BrowserWindow({
    ...options,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0c0f',
    webPreferences: secureWebPreferences()
  })
  windows.set(page, win)
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    if (windows.get(page) === win) windows.delete(page)
  })
  loadPage(win, page, query)
  return win
}

/** Home: sessions, resumes, prep packs, practice. */
export function openHomeWindow(): BrowserWindow {
  return openPage('home', {
    width: 1200,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME
  })
}

/** The new / edit session wizard (`sessionId` to edit a planned session). */
export function openWizardWindow(sessionId?: string): BrowserWindow {
  return openPage(
    'wizard',
    { width: 1100, height: 800, minWidth: 860, minHeight: 600, title: `${APP_NAME} · New session` },
    sessionId ? { id: sessionId } : {}
  )
}

/** A session's report (notes, transcript, answers). */
export function openReportWindow(sessionId: string): BrowserWindow {
  return openPage(
    'report',
    { width: 1000, height: 760, minWidth: 760, minHeight: 560, title: `${APP_NAME} · Report` },
    { id: sessionId }
  )
}
