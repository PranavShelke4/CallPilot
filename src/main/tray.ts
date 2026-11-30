/**
 * System tray icon. Its colour follows the app status (grey idle, green listening, amber
 * thinking, red error). Left-click shows/hides the overlay; right-click opens the menu,
 * which is rebuilt every time so labels, checkmarks and shortcut hints are current.
 */
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import { APP_NAME } from '@shared/constants'
import type { OverlayStatus } from '@shared/types'
import {
  endSessionWithNotes,
  getAppState,
  onAppStateChanged,
  startNewSession,
  toggleListening
} from './appState'
import { getMicState, saveDebugRecording, setMicMuted } from './audio'
import { createLogger } from './logger'
import { getSettings, updateSettings } from './settings'
import { getShortcutsState } from './shortcuts'
import {
  getOverlayWindow,
  openHomeWindow,
  openSettingsWindow,
  sendToOverlay,
  toggleOverlayVisibility
} from './windows'
import { IpcChannels } from '@shared/ipc'
import { stealthLockError } from '@shared/stealth'
import { renderDot, STATUS_COLORS, TRAY_BASE_SIZE, TRAY_SCALES } from './trayIcon'
import type { ShortcutAction } from '@shared/shortcuts'

const log = createLogger('tray')

const STATUS_LABEL: Record<OverlayStatus, string> = {
  idle: 'Idle',
  listening: 'Listening',
  thinking: 'Thinking',
  error: 'Error'
}

let tray: Tray | null = null
const icons = new Map<OverlayStatus, Electron.NativeImage>()

function iconFor(status: OverlayStatus): Electron.NativeImage {
  const cached = icons.get(status)
  if (cached) return cached
  const image = nativeImage.createEmpty()
  for (const scaleFactor of TRAY_SCALES) {
    const size = Math.round(TRAY_BASE_SIZE * scaleFactor)
    image.addRepresentation({
      scaleFactor,
      width: size,
      height: size,
      buffer: renderDot(size, STATUS_COLORS[status])
    })
  }
  icons.set(status, image)
  return image
}

/** The accelerator a shortcut is actually registered under (fallbacks included), if any. */
function activeAccelerator(action: ShortcutAction): string | undefined {
  const status = getShortcutsState().status[action]
  return status.state === 'registered' || status.state === 'fallback'
    ? status.accelerator
    : undefined
}

/** Shows a shortcut hint next to a menu item without registering it as a menu shortcut. */
function hint(action: ShortcutAction): Partial<MenuItemConstructorOptions> {
  const accelerator = activeAccelerator(action)
  return accelerator ? { accelerator, registerAccelerator: false } : {}
}

function buildMenu(): Menu {
  const { listening } = getAppState()
  const settings = getSettings()
  const overlayVisible = getOverlayWindow()?.isVisible() ?? false

  return Menu.buildFromTemplate([
    { label: 'Open CallPilot', click: () => openHomeWindow() },
    { type: 'separator' },
    {
      label: overlayVisible ? 'Hide overlay' : 'Show overlay',
      ...hint('toggleOverlay'),
      click: () => toggleOverlayVisibility()
    },
    {
      label: listening ? 'Stop listening' : 'Start listening',
      ...hint('toggleListening'),
      click: () => toggleListening()
    },
    ...(settings.captureMic
      ? [
          {
            label: 'Mute microphone',
            type: 'checkbox' as const,
            checked: getMicState().muted,
            click: (item: Electron.MenuItem) => void setMicMuted(item.checked)
          }
        ]
      : []),
    { label: 'New session', click: () => startNewSession() },
    { label: 'End session and write notes', click: () => void endSessionWithNotes() },
    { type: 'separator' },
    {
      label: 'Stealth mode',
      type: 'checkbox',
      checked: settings.stealthMode,
      click: (item) => {
        const locked = stealthLockError(
          { stealthMode: item.checked },
          getSettings(),
          getAppState().listening
        )
        if (locked) {
          item.checked = true
          sendToOverlay(IpcChannels.events.OverlayToast, {
            text: 'Stealth is locked on while listening'
          })
          return
        }
        updateSettings({ stealthMode: item.checked })
      }
    },
    {
      label: app.isPackaged ? 'Launch at startup' : 'Launch at startup (installed app only)',
      type: 'checkbox',
      checked: settings.launchAtStartup,
      click: (item) => updateSettings({ launchAtStartup: item.checked })
    },
    { type: 'separator' },
    ...(settings.audioDebugBuffer
      ? [
          {
            label: 'Save last 30 s of audio',
            click: () => {
              try {
                saveDebugRecording()
              } catch (error) {
                log.warn('Could not save debug audio', error)
              }
            }
          }
        ]
      : []),
    { label: 'Settings…', click: () => openSettingsWindow() },
    { label: `Quit ${APP_NAME}`, click: () => app.quit() }
  ])
}

function refresh(): void {
  if (!tray || tray.isDestroyed()) return
  const { status, errorMessage } = getAppState()
  tray.setImage(iconFor(status))
  tray.setToolTip(
    `${APP_NAME} · ${STATUS_LABEL[status]}${status === 'error' && errorMessage ? `: ${errorMessage}` : ''}`
  )
}

export function createTray(): Tray {
  if (tray && !tray.isDestroyed()) return tray
  tray = new Tray(iconFor(getAppState().status))
  refresh()

  tray.on('click', () => toggleOverlayVisibility())
  tray.on('right-click', () => tray?.popUpContextMenu(buildMenu()))

  const unsubscribe = onAppStateChanged(refresh)
  app.once('will-quit', () => {
    unsubscribe()
    tray?.destroy()
    tray = null
  })
  log.info('Tray icon created')
  return tray
}
