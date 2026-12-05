import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'

const alias = {
  '@shared': resolve(__dirname, 'src/shared')
}

/** Dev server only: /gallery serves the component gallery (it is never in a build). */
function galleryRoute(): Plugin {
  return {
    name: 'callpilot-gallery-route',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url === '/gallery' || req.url === '/gallery/') req.url = '/gallery.html'
        next()
      })
    }
  }
}

export default defineConfig({
  main: {
    resolve: { alias }
  },
  preload: {
    resolve: { alias }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        ...alias,
        '@renderer': resolve(__dirname, 'src/renderer/src'),
        '@ui': resolve(__dirname, 'src/renderer/ui')
      }
    },
    plugins: [react(), tailwindcss(), galleryRoute()],
    build: {
      rollupOptions: {
        input: {
          overlay: resolve(__dirname, 'src/renderer/overlay.html'),
          settings: resolve(__dirname, 'src/renderer/settings.html'),
          audio: resolve(__dirname, 'src/renderer/audio.html'),
          select: resolve(__dirname, 'src/renderer/select.html'),
          home: resolve(__dirname, 'src/renderer/home.html'),
          wizard: resolve(__dirname, 'src/renderer/wizard.html'),
          report: resolve(__dirname, 'src/renderer/report.html'),
          meeting: resolve(__dirname, 'src/renderer/meeting.html')
        }
      }
    }
  }
})
