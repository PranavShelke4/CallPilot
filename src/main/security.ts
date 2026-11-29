import { app, session, shell } from 'electron'
import { trustedOrigins } from './windows'

/**
 * App-wide hardening applied to every webContents:
 * - no navigation away from the app's own pages
 * - no new windows from the renderer (https links open in the system browser)
 * - no <webview> tags
 * - every permission request (camera, mic, notifications, ...) denied until a
 *   feature explicitly allows it
 */
export function applySecurityPolicies(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false)
  })
  session.defaultSession.setPermissionCheckHandler(() => false)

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
