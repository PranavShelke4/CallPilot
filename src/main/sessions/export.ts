/** Saving a past session as Markdown or PDF (a save dialog, then the file). */
import { writeFileSync } from 'node:fs'
import { BrowserWindow, dialog } from 'electron'

const safeName = (title: string) =>
  title
    // eslint-disable-next-line no-control-regex -- control characters aren't allowed in file names
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .trim()
    .slice(0, 80) || 'session'

export async function saveMarkdownFile(
  title: string,
  markdown: string
): Promise<{ saved: boolean }> {
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: `${safeName(title)}.md`,
    filters: [{ name: 'Markdown', extensions: ['md'] }]
  })
  if (canceled || !filePath) return { saved: false }
  writeFileSync(filePath, markdown, 'utf8')
  return { saved: true }
}

const PRINT_CSS = `
  body { font: 11pt/1.5 'Segoe UI', system-ui, sans-serif; color: #111; margin: 0; }
  h1 { font-size: 18pt; margin: 0 0 8pt; } h2 { font-size: 13pt; margin: 16pt 0 6pt; border-bottom: 1px solid #ddd; padding-bottom: 2pt; }
  h3 { font-size: 11pt; margin: 10pt 0 4pt; } ul { padding-left: 16pt; } li { margin: 2pt 0; }
  code { font-family: Consolas, monospace; font-size: 9.5pt; } pre { background: #f5f5f5; padding: 6pt; white-space: pre-wrap; }
  p { margin: 4pt 0; } table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 2pt 4pt; }
`

/**
 * Prints HTML (rendered from the session's Markdown in the settings window) to a PDF. The
 * page is loaded in a hidden window with JavaScript off, so nothing in it can run.
 */
export async function savePdfFile(title: string, bodyHtml: string): Promise<{ saved: boolean }> {
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: `${safeName(title)}.pdf`,
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  })
  if (canceled || !filePath) return { saved: false }
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>${PRINT_CSS}</style></head><body>${bodyHtml}</body></html>`
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdf = await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 }
    })
    writeFileSync(filePath, pdf)
    return { saved: true }
  } finally {
    win.destroy()
  }
}
