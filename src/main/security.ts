import { app, session, shell } from 'electron'
import { isLiveViewPermission } from './stealth'
import { trustedOrigins } from './windows'

/**
 * App-wide hardening applied to every webContents:
 * - no navigation away from the app's own pages
 * - no new windows from the renderer (https links open in the system browser)
 * - no <webview> tags
 * - every permission request (camera, mic, notifications, ...) denied, except screen
 *   video for the Stealth Test live view in the settings page (never audio)
 */
export function applySecurityPolicies(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const audio = 'mediaTypes' in details && (details.mediaTypes ?? []).includes('audio')
    callback(!audio && isLiveViewPermission(permission, details.requestingUrl))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    isLiveViewPermission(permission, details.requestingUrl)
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
