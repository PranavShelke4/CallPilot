// Must be the first import: pins the data folder before any store is created.
import './userData'
import { app, BrowserWindow } from 'electron'
import { registerIpcHandlers } from './ipc'
import { checkStoreLocations } from './db/stores'
import { initLogger, logger } from './logger'
import { applySecurityPolicies } from './security'
import { getSettings, onSettingsChanged } from './settings'
import { applyLaunchAtStartup, launchedAtStartup } from './startup'
import { createTray } from './tray'
import { deepLinkFrom, handleDeepLink, registerDeepLinkProtocol } from './cloud'
import { initSession } from './appState'
import { closeDb } from './db/mongo'
import { IpcChannels } from '@shared/ipc'
import { sendEvent } from './ipc/events'
import { initKnowledge, onKnowledgeChanged } from './rag'
import { currentSession, endCurrentSession } from './sessions'
import { deleteSessionsOlderThan } from './sessions/history'
import { initShortcuts } from './shortcuts'
import { installDisplayMediaHandler } from './displayMedia'
import { createOverlayWindow, openHomeWindow } from './windows'
import { installPerfHooks } from './perf'
import { initTerms } from './terms'
import { initMeetingDetection } from './meetings'

initLogger()

const misplaced = checkStoreLocations()
if (misplaced.length) logger.error(`Stores opened outside the data folder: ${misplaced.join(', ')}`)

// Allow only one running instance.
if (!app.requestSingleInstanceLock()) {
  logger.info('Another instance is already running; quitting')
  app.quit()
} else {
  // Single instance: launching CallPilot again just shows the running overlay.
  app.on('second-instance', (_event, argv) => {
    // Windows delivers callpilot:// sign-in links as a second launch with the link in argv.
    const link = deepLinkFrom(argv)
    if (link) {
      logger.info('Sign-in link received')
      void handleDeepLink(link)
      return
    }
    logger.info('Second launch: opening Home')
    openHomeWindow()
  })
  // macOS delivers them as an event.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    void handleDeepLink(url)
  })

  /** Privacy: delete sessions older than the configured number of days. */
  const runAutoDelete = () => {
    void deleteSessionsOlderThan(getSettings().autoDeleteDays, currentSession().id).catch(() => {})
  }

  void app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.callpilot.app')

    applySecurityPolicies()
    installDisplayMediaHandler()
    registerIpcHandlers()
    // Home (the dashboard) opens first; the overlay stays hidden until a session starts.
    // (The test harnesses, CALLPILOT_PERF=1, drive the overlay directly and keep it visible.)
    const harness = !app.isPackaged && process.env['CALLPILOT_PERF'] === '1'
    createOverlayWindow({ startHidden: !harness })
    if (!launchedAtStartup() && !harness) openHomeWindow()
    initShortcuts()
    initTerms() // the clipboard helper, when it's on
    initMeetingDetection() // when it's on (Settings › General)
    createTray()
    initSession()
    registerDeepLinkProtocol()
    // Started by a sign-in link (cold start): handle it once the app is ready.
    const startupLink = deepLinkFrom(process.argv)
    if (startupLink) void handleDeepLink(startupLink)
    // Connects to the database (if configured), then loads the profile and global documents.
    void initKnowledge().then(() => runAutoDelete())
    setInterval(runAutoDelete, 12 * 60 * 60 * 1000).unref()
    onKnowledgeChanged((info) => {
      for (const win of BrowserWindow.getAllWindows()) {
        sendEvent(win.webContents, IpcChannels.events.DocsChanged, info)
      }
    })

    // Keep the OS login item in sync with the setting.
    if (app.isPackaged) applyLaunchAtStartup(getSettings().launchAtStartup)
    onSettingsChanged((next, previous) => {
      if (next.launchAtStartup !== previous.launchAtStartup) {
        applyLaunchAtStartup(next.launchAtStartup)
      }
    })
    installPerfHooks() // dev only, CALLPILOT_PERF=1
    logger.info(`CallPilot ${app.getVersion()} started`)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createOverlayWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  // Close the session record before exiting (waits at most 3 s for the database).
  let ending = false
  app.on('before-quit', (event) => {
    if (ending) return
    ending = true
    event.preventDefault()
    const timeout = new Promise((resolve) => setTimeout(resolve, 3000))
    void Promise.race([endCurrentSession(), timeout])
      .catch(() => {})
      .finally(() => {
        void closeDb()
        app.quit()
      })
  })

  app.on('will-quit', () => {
    logger.info('CallPilot quitting')
  })
}
