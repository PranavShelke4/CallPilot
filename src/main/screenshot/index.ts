/**
 * Screenshot and ask (Ctrl+Shift+S): captures the display the overlay is on at full
 * resolution, optionally lets the user drag a region, downscales it (1600 px, JPEG 80%)
 * and sends it to the vision model with the session mode's screenshot prompt.
 *
 * The overlay is left out of the capture by content protection (stealth mode). With stealth
 * mode off it's hidden for the moment of the capture instead.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, screen, shell } from 'electron'
import type { Attachment } from '../attachments'
import { encodeImage } from '../attachments'
import { selectionToImageRect } from '../attachments/process'
import { captureDisplay } from '../displayMedia'
import { createLogger } from '../logger'
import { currentSession } from '../sessions'
import { getSettings } from '../settings'
import { getOverlayWindow, hideOverlay, showOverlay } from '../windows'
import { selectRegion } from '../windows/selectionWindow'

const log = createLogger('screenshot')

let busy = false

export function screenshotFolder(): string {
  return join(app.getPath('userData'), 'screenshots')
}

export async function openScreenshotFolder(): Promise<void> {
  const folder = screenshotFolder()
  mkdirSync(folder, { recursive: true })
  const error = await shell.openPath(folder)
  if (error) throw new Error(error)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Captures (and crops) a screenshot; null if one is already in progress. */
export async function captureScreenshot(): Promise<Attachment | null> {
  if (busy) return null
  busy = true
  try {
    const overlay = getOverlayWindow()
    const overlayVisible = overlay?.isVisible() ?? false
    const display =
      overlay && overlayVisible
        ? screen.getDisplayMatching(overlay.getBounds())
        : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const settings = getSettings()

    // Without content protection the overlay would be in the picture: hide it briefly.
    const hide = !settings.stealthMode && overlayVisible
    if (hide) {
      hideOverlay()
      await sleep(150)
    }
    let image
    try {
      image = await captureDisplay(display)
    } finally {
      if (hide) showOverlay()
    }

    if (settings.screenshotSelectRegion) {
      const rect = await selectRegion(display)
      const crop = rect && selectionToImageRect(rect, display.bounds, image.getSize())
      if (crop) image = image.crop(crop)
    }

    const { jpeg, thumbnail } = encodeImage(image)
    const takenAt = new Date()
    const name = `Screenshot ${takenAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    if (settings.saveScreenshots) {
      const folder = join(screenshotFolder(), currentSession().id)
      mkdirSync(folder, { recursive: true })
      const file = join(folder, `screenshot-${takenAt.toISOString().replace(/[:.]/g, '-')}.jpg`)
      writeFileSync(file, jpeg)
      log.info('Screenshot saved to the screenshots folder')
    }
    log.info(
      `Screenshot taken (${image.getSize().width}x${image.getSize().height}, ${Math.round(jpeg.length / 1024)} KB)`
    )
    return {
      info: { id: randomUUID(), kind: 'image', name, bytes: jpeg.length, thumbnail },
      image: jpeg,
      screenshot: true
    }
  } finally {
    busy = false
  }
}
