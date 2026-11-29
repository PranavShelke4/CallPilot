import { app, session, shell } from 'electron'
import { isCapturePermissionAllowed } from './displayMedia'
import { trustedOrigins } from './windows'

/**
 * App-wide hardening applied to every webContents:
 * - no navigation away from the app's own pages
 * - no new windows from the renderer (https links open in the system browser)
 * - no <webview> tags
 * - every permission request (camera, mic, notifications, ...) denied, except screen/
 *   system-audio capture for the audio worker and screen video for the settings page
 */
export function applySecurityPolicies(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const audio = 'mediaTypes' in details && (details.mediaTypes ?? []).includes('audio')
    callback(isCapturePermissionAllowed(permission, details.requestingUrl, audio))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    isCapturePermissionAllowed(permission, details.requestingUrl, false)
  )

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!trustedOrigins().some((origin) => url.startsWith(origin))) {
        event.preventDefault()
      }
    })

    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) void shell.openExternal(url)
      return { action: 'deny' }
    })

    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
    })
  })
}
