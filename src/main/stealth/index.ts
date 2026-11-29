/**
 * Stealth Test page support: system info, the automated capture test, and the screen
 * source for the page's live view.
 */
import os from 'node:os'
import { desktopCapturer, screen, session, type Display, type NativeImage } from 'electron'
import { IpcChannels } from '@shared/ipc'
import type { CaptureTestResult, StealthInfo } from '@shared/stealth'
import { createLogger } from '../logger'
import { captureExclusionSupport, parseWindowsBuild } from '../platform/windowsBuild'
import { getSettings } from '../settings'
import { trustedOrigins } from '../windows/common'
import { createOverlayWindow, getOverlayWindow, sendToOverlay } from '../windows'
import {
  captureVerdict,
  meanAbsDiff,
  overlayRegionInImage,
  regionStats,
  type Bitmap
} from './analysis'

const log = createLogger('stealth')

/** Time for the overlay to hide/show and paint before each capture. */
const SETTLE_MS = 450
const PREVIEW_WIDTH = 960

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function getStealthInfo(): StealthInfo {
  const support = captureExclusionSupport(process.platform, os.release())
  return {
    platform: process.platform,
    osRelease: os.release(),
    windowsBuild: process.platform === 'win32' ? parseWindowsBuild(os.release()) : null,
    captureExclusion: support.kind,
    stealthMode: getSettings().stealthMode,
    overlayVisible: getOverlayWindow()?.isVisible() ?? false
  }
}

async function screenSourceFor(display: Display, thumbnail: { width: number; height: number }) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: thumbnail })
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
  if (!source) throw new Error('No screen available to capture')
  return source
}

async function captureDisplay(display: Display): Promise<NativeImage> {
  const size = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor)
  }
  const image = (await screenSourceFor(display, size)).thumbnail
  if (image.isEmpty()) throw new Error('The screen capture came back empty')
  return image
}

function toBitmap(image: NativeImage): Bitmap {
  const { width, height } = image.getSize()
  return { data: new Uint8Array(image.toBitmap()), width, height }
}

function toPreview(image: NativeImage): string {
  const small = image.resize({ width: PREVIEW_WIDTH, quality: 'good' })
  return `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}`
}

let running = false

/**
 * Captures the overlay's display twice through desktopCapturer, the same OS capture
 * path screen-sharing apps use:
 *   1. reference: overlay hidden (the background)
 *   2. test: overlay shown, filled with a magenta marker when stealth mode is on
 * then compares the overlay's region. See analysis.ts for the verdict rules.
 *
 * The marker only shows while stealth mode is on. With stealth off the overlay is
 * already visible to any capture, so the test runs without it and is expected to fail.
 */
export async function runCaptureTest(): Promise<CaptureTestResult> {
  if (running) throw new Error('A capture test is already running')
  running = true

  const win = getOverlayWindow() ?? createOverlayWindow()
  const wasVisible = win.isVisible()
  const opacity = win.getOpacity()
  const markerShown = getSettings().stealthMode

  try {
    const bounds = win.getBounds()
    const display = screen.getDisplayMatching(bounds)

    win.hide()
    await delay(SETTLE_MS)
    const reference = await captureDisplay(display)

    if (markerShown) sendToOverlay(IpcChannels.events.OverlayStealthMarker, { visible: true })
    win.setOpacity(1)
    win.showInactive()
    await delay(SETTLE_MS)
    const test = await captureDisplay(display)

    const refBitmap = toBitmap(reference)
    const testBitmap = toBitmap(test)
    const region = overlayRegionInImage(bounds, display.bounds, refBitmap)
    if (region.width < 8 || region.height < 8) {
      throw new Error('The overlay is outside the captured screen')
    }

    const testStats = regionStats(testBitmap, region)
    const refStats = regionStats(refBitmap, region)
    const stats = {
      meanAbsDiff: Math.round(meanAbsDiff(refBitmap, testBitmap, region) * 10) / 10,
      markerRatio: Math.round(testStats.markerRatio * 1000) / 1000,
      blackRatio: Math.round(testStats.blackRatio * 1000) / 1000,
      referenceBlackRatio: Math.round(refStats.blackRatio * 1000) / 1000
    }
    const { verdict, reason } = captureVerdict({ markerShown, ...stats })
    log.info(`Capture test: ${verdict.toUpperCase()}`, stats)

    const displays = screen.getAllDisplays()
    return {
      verdict,
      reason,
      markerShown,
      referenceImage: toPreview(reference),
      testImage: toPreview(test),
      overlayRegion: {
        x: region.x / refBitmap.width,
        y: region.y / refBitmap.height,
        width: region.width / refBitmap.width,
        height: region.height / refBitmap.height
      },
      stats,
      displayLabel:
        displays.length > 1
          ? `Display ${displays.findIndex((d) => d.id === display.id) + 1} of ${displays.length}`
          : 'Primary display'
    }
  } finally {
    sendToOverlay(IpcChannels.events.OverlayStealthMarker, { visible: false })
    if (!win.isDestroyed()) {
      win.setOpacity(opacity)
      if (wasVisible) win.showInactive()
      else win.hide()
    }
    running = false
  }
}

function isSettingsPage(url: string | undefined): boolean {
  if (!url) return false
  return trustedOrigins().some((o) => url.startsWith(o)) && /\/settings\.html(?:[?#]|$)/.test(url)
}

/**
 * Lets the settings page's live view call getDisplayMedia(). The request is answered
 * with the overlay's screen, without a picker, and only for the settings page;
 * every other page gets nothing.
 */
export function installLiveViewHandler(): void {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (!isSettingsPage(request.frame?.url)) {
      log.warn(`Refused screen capture for ${request.frame?.url ?? 'unknown frame'}`)
      callback(null)
      return
    }
    const overlay = getOverlayWindow()
    const display = overlay
      ? screen.getDisplayMatching(overlay.getBounds())
      : screen.getPrimaryDisplay()
    screenSourceFor(display, { width: 1, height: 1 })
      .then((source) => callback({ video: source }))
      .catch((error: unknown) => {
        log.error('Live view: no screen source', error)
        callback(null)
      })
  })
}

/** Permission checks for the live view, used by security.ts. */
export function isLiveViewPermission(permission: string, url: string | undefined): boolean {
  return (permission === 'display-capture' || permission === 'media') && isSettingsPage(url)
}
