import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { MAX_TEXT_CHARS } from '@shared/attachments'
import {
  AttachmentError,
  decodeText,
  detectKind,
  firstPdfPages,
  fitWithin,
  selectionToImageRect
} from './process'

const bytes = (...values: number[]) => new Uint8Array(values)
const utf8 = (text: string) => new TextEncoder().encode(text)

async function pdfWithPages(count: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < count; i++) doc.addPage([200, 200]).drawText(`Page ${i + 1}`)
  return doc.save()
}

describe('detectKind', () => {
  it('reads the file signature, not the name', () => {
    expect(detectKind('notes.txt', utf8('%PDF-1.7 ...'))).toBe('pdf')
    expect(detectKind('a.bin', bytes(0x89, 0x50, 0x4e, 0x47, 1))).toBe('image')
    expect(detectKind('a', bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image')
    expect(detectKind('a', utf8('RIFF\0\0\0\0WEBPVP8 '))).toBe('image')
  })

  it('accepts code and text by extension, refuses other binaries', () => {
    expect(detectKind('main.py', utf8('print(1)'))).toBe('text')
    expect(detectKind('Dockerfile', utf8('FROM node'))).toBe('text')
    expect(() => detectKind('setup.exe', bytes(0x4d, 0x5a))).toThrow(AttachmentError)
  })
})

describe('decodeText', () => {
  it('decodes UTF-8, drops a BOM and normalises line endings', () => {
    expect(decodeText('a.ts', utf8('\uFEFFconst a = 1\r\nconst b = 2'))).toEqual({
      text: 'const a = 1\nconst b = 2',
      truncated: false
    })
  })

  it('refuses binary and non-UTF-8 files', () => {
    expect(() => decodeText('a.txt', utf8('abc\u0000def'))).toThrow('looks like a binary file')
    expect(() => decodeText('a.txt', bytes(0xc3, 0x28))).toThrow("isn't a UTF-8 text file")
  })

  it(`cuts very long files at ${MAX_TEXT_CHARS} characters`, () => {
    const result = decodeText('big.log', utf8('x'.repeat(MAX_TEXT_CHARS + 10)))
    expect(result.text).toHaveLength(MAX_TEXT_CHARS)
    expect(result.truncated).toBe(true)
  })
})

describe('firstPdfPages', () => {
  it('keeps the first 10 pages of a longer PDF', async () => {
    const result = await firstPdfPages('long.pdf', await pdfWithPages(12))
    expect(result).toMatchObject({ sent: 10, total: 12 })
    expect((await PDFDocument.load(result.data)).getPageCount()).toBe(10)
  })

  it('passes a short PDF through unchanged', async () => {
    const original = await pdfWithPages(3)
    const result = await firstPdfPages('short.pdf', original)
    expect(result).toMatchObject({ sent: 3, total: 3 })
    expect(Buffer.compare(result.data, Buffer.from(original))).toBe(0)
  })

  it('explains an unreadable PDF', async () => {
    await expect(firstPdfPages('broken.pdf', utf8('%PDF-1.4 nonsense'))).rejects.toThrow(
      "broken.pdf isn't a readable PDF"
    )
  })
})

describe('screenshot geometry', () => {
  it('downscales to 1600 px on the long side, never up', () => {
    expect(fitWithin(3840, 2160, 1600)).toEqual({ width: 1600, height: 900 })
    expect(fitWithin(1080, 1920, 1600)).toEqual({ width: 900, height: 1600 })
    expect(fitWithin(1200, 800, 1600)).toEqual({ width: 1200, height: 800 })
  })

  it('maps a selection in DIPs onto the full-resolution capture (150% scaling)', () => {
    const display = { width: 2560, height: 1440 } // DIPs
    const image = { width: 3840, height: 2160 } // physical pixels
    expect(
      selectionToImageRect({ x: 100, y: 200, width: 400, height: 300 }, display, image)
    ).toEqual({ x: 150, y: 300, width: 600, height: 450 })
    // Clamped to the image; a tiny selection is treated as none.
    expect(
      selectionToImageRect({ x: 2500, y: 1400, width: 500, height: 500 }, display, image)
    ).toEqual({ x: 3750, y: 2100, width: 90, height: 60 })
    expect(selectionToImageRect({ x: 10, y: 10, width: 3, height: 3 }, display, image)).toBeNull()
  })
})
