/**
 * Screen and system-audio capture (getDisplayMedia) for the app's own pages. Answered
 * here, without a picker, and only for:
 *   - the audio worker: screen video (required by the API, dropped at once) plus WASAPI
 *     loopback audio, i.e. what plays through the speakers
 *   - the settings page (Stealth test live view): screen video only, never audio
 * Every other page gets nothing.
 */
import { desktopCapturer, screen, session, type Display, type NativeImage } from 'electron'
import { createLogger } from './logger'
import { getOverlayWindow } from './windows'
import { pageOf } from './windows/common'

const log = createLogger('media')

export async function screenSourceFor(
  display: Display,
  thumbnail: { width: number; height: number } = { width: 1, height: 1 }
) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: thumbnail })
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
  if (!source) throw new Error('No screen available to capture')
  return source
}

function overlayDisplay(): Display {
  const overlay = getOverlayWindow()
  return overlay ? screen.getDisplayMatching(overlay.getBounds()) : screen.getPrimaryDisplay()
}

export function installDisplayMediaHandler(): void {
  session.defaultSession.setDisplayMediaRequestHandler(
    (request, callback) => {
      const page = pageOf(request.frame?.url)
      if (page !== 'audio' && page !== 'settings') {
        log.warn(`Refused screen capture for ${request.frame?.url ?? 'unknown frame'}`)
        callback(null)
        return
      }
      screenSourceFor(overlayDisplay())
        .then((video) => callback(page === 'audio' ? { video, audio: 'loopback' } : { video }))
        .catch((error: unknown) => {
          log.error('No screen source for capture', error)
          callback(null)
        })
    },
    { useSystemPicker: false }
  )
}

/** Permission rule for capture, used by security.ts. */
export function isCapturePermissionAllowed(
  permission: string,
  url: string | undefined,
  wantsAudio: boolean
): boolean {
  if (permission !== 'display-capture' && permission !== 'media') return false
  const page = pageOf(url)
  if (page === 'audio') return true
  if (page === 'settings') return !wantsAudio
  return false
}

/** The whole display at full resolution (physical pixels). Content-protected windows are left out. */
export async function captureDisplay(display: Display): Promise<NativeImage> {
  const size = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor)
  }
  const image = (await screenSourceFor(display, size)).thumbnail
  if (image.isEmpty()) throw new Error('The screen capture came back empty')
  return image
}
