import { app, BrowserWindow } from 'electron'
import { APP_NAME } from '@shared/constants'
import { secureWebPreferences } from './common'

let galleryWindow: BrowserWindow | null = null

/**
 * Dev only: the component gallery (src/renderer/ui/gallery). It exists only on the Vite dev
 * server (`npm run dev`); production builds don't contain it.
 */
export function openGalleryWindow(): void {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (app.isPackaged || !devServer) {
    throw new Error('The component gallery is only available in development (npm run dev)')
  }
  if (galleryWindow && !galleryWindow.isDestroyed()) {
    galleryWindow.focus()
    return
  }
  galleryWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    title: `${APP_NAME} components`,
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences()
  })
  galleryWindow.on('closed', () => {
    galleryWindow = null
  })
  void galleryWindow.loadURL(`${devServer}/gallery.html`)
}
