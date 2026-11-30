/**
 * Turning dropped files into something a model can read (no Electron imports, so it's
 * testable): detect the kind, decode text, cut PDFs to their first pages, and the geometry
 * for cropping/downscaling screenshots.
 */
import { PDFDocument } from 'pdf-lib'
import {
  extensionOf,
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  MAX_TEXT_CHARS,
  TEXT_EXTENSIONS,
  type AttachmentKind,
  type ScreenRect
} from '@shared/attachments'

export class AttachmentError extends Error {}

const startsWith = (bytes: Uint8Array, ...sig: number[]) => sig.every((b, i) => bytes[i] === b)

/** Kind from the file's contents (magic bytes), falling back to the extension for text. */
export function detectKind(name: string, bytes: Uint8Array): AttachmentKind {
  if (startsWith(bytes, 0x25, 0x50, 0x44, 0x46)) return 'pdf' // %PDF
  if (
    startsWith(bytes, 0x89, 0x50, 0x4e, 0x47) || // PNG
    startsWith(bytes, 0xff, 0xd8, 0xff) || // JPEG
    startsWith(bytes, 0x47, 0x49, 0x46, 0x38) || // GIF
    (startsWith(bytes, 0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) // RIFF....WEBP
  ) {
    return 'image'
  }
  const ext = extensionOf(name)
  if (TEXT_EXTENSIONS.has(ext) || ext === '') return 'text'
  throw new AttachmentError(`${name}: only images, PDFs and code/text files can be attached`)
}

/** UTF-8 text of a code/text file, cut to MAX_TEXT_CHARS. Binary files are refused. */
export function decodeText(name: string, bytes: Uint8Array): { text: string; truncated: boolean } {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new AttachmentError(`${name} isn't a UTF-8 text file`)
  }
  if (text.includes('\u0000')) throw new AttachmentError(`${name} looks like a binary file`)
  text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  return text.length > MAX_TEXT_CHARS
    ? { text: text.slice(0, MAX_TEXT_CHARS), truncated: true }
    : { text, truncated: false }
}

/** The first `maxPages` pages of a PDF, as a new PDF. */
export async function firstPdfPages(
  name: string,
  bytes: Uint8Array,
  maxPages = MAX_PDF_PAGES
): Promise<{ data: Buffer; sent: number; total: number }> {
  if (bytes.length > MAX_PDF_BYTES) throw new AttachmentError(`${name} is over 20 MB`)
  try {
    // pdf-lib parses lazily: a broken file can load and only fail on the page tree.
    const source = await PDFDocument.load(bytes, { ignoreEncryption: false })
    const total = source.getPageCount()
    if (total === 0) throw new AttachmentError(`${name} has no pages`)
    if (total <= maxPages) return { data: Buffer.from(bytes), sent: total, total }
    const out = await PDFDocument.create()
    const pages = await out.copyPages(
      source,
      Array.from({ length: maxPages }, (_, i) => i)
    )
    for (const page of pages) out.addPage(page)
    return { data: Buffer.from(await out.save()), sent: maxPages, total }
  } catch (error) {
    if (error instanceof AttachmentError) throw error
    const encrypted = String(error).toLowerCase().includes('encrypt')
    throw new AttachmentError(
      encrypted ? `${name} is password-protected` : `${name} isn't a readable PDF`
    )
  }
}

/** Width/height scaled down so the long side is at most `maxSide` (never scaled up). */
export function fitWithin(
  width: number,
  height: number,
  maxSide: number
): { width: number; height: number } {
  const long = Math.max(width, height)
  if (long <= maxSide) return { width, height }
  const scale = maxSide / long
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}

/**
 * A selection made in the region layer (DIPs of the display) as a pixel rectangle of the
 * captured image, clamped to it. Null when the selection is too small to be deliberate.
 */
export function selectionToImageRect(
  rect: ScreenRect,
  display: { width: number; height: number },
  image: { width: number; height: number }
): ScreenRect | null {
  const sx = image.width / display.width
  const sy = image.height / display.height
  const x = Math.max(0, Math.round(rect.x * sx))
  const y = Math.max(0, Math.round(rect.y * sy))
  const width = Math.min(image.width - x, Math.round(rect.width * sx))
  const height = Math.min(image.height - y, Math.round(rect.height * sy))
  return width >= 8 && height >= 8 ? { x, y, width, height } : null
}
