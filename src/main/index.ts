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
import { initShortcuts } from './shortcuts'
import { installDisplayMediaHandler } from './displayMedia'
import { createOverlayWindow, showOverlay } from './windows'

initLogger()

const misplaced = checkStoreLocations()
if (misplaced.length) logger.error(`Stores opened outside the data folder: ${misplaced.join(', ')}`)

// Allow only one running instance.
if (!app.requestSingleInstanceLock()) {
  logger.info('Another instance is already running; quitting')
  app.quit()
} else {
  // Single instance: launching CallPilot again just shows the running overlay.
  app.on('second-instance', () => {
    logger.info('Second launch: showing the existing overlay')
    showOverlay()
  })

  void app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.callpilot.app')

    applySecurityPolicies()
    installDisplayMediaHandler()
    registerIpcHandlers()
    createOverlayWindow({ startHidden: launchedAtStartup() })
    initShortcuts()
    createTray()

    // Keep the OS login item in sync with the setting.
    if (app.isPackaged) applyLaunchAtStartup(getSettings().launchAtStartup)
    onSettingsChanged((next, previous) => {
      if (next.launchAtStartup !== previous.launchAtStartup) {
        applyLaunchAtStartup(next.launchAtStartup)
      }
    })
    logger.info(`CallPilot ${app.getVersion()} started`)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createOverlayWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    logger.info('CallPilot quitting')
  })
}
