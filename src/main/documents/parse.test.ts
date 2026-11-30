import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { DocumentError, parseDocument, pastedDocument, tidyText } from './parse'

const utf8 = (text: string) => new TextEncoder().encode(text)

describe('parseDocument', () => {
  it('extracts the text of a PDF', async () => {
    const pdf = await PDFDocument.create()
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    pdf
      .addPage([400, 200])
      .drawText('Priya Sharma, senior backend engineer', { x: 20, y: 150, size: 12, font })
    pdf
      .addPage([400, 200])
      .drawText('Led the payments migration at Acme', { x: 20, y: 150, size: 12, font })
    const doc = await parseDocument('resume.pdf', await pdf.save())
    expect(doc.type).toBe('pdf')
    expect(doc.text).toContain('Priya Sharma')
    expect(doc.text).toContain('payments migration')
  })

  it('reads text and Markdown files', async () => {
    expect(await parseDocument('notes.md', utf8('# Notes\r\n\r\n\r\n\r\nLine  \nNext'))).toEqual({
      name: 'notes.md',
      type: 'text',
      text: '# Notes\n\nLine\nNext'
    })
  })

  it('explains unsupported, empty and broken files', async () => {
    await expect(parseDocument('old.doc', utf8('x'))).rejects.toThrow('save it as .docx or PDF')
    await expect(parseDocument('photo.png', new Uint8Array([0x89, 0x50]))).rejects.toThrow(
      'use PDF, DOCX, TXT or Markdown'
    )
    await expect(parseDocument('empty.txt', utf8('   \n '))).rejects.toThrow('has no text')
    await expect(parseDocument('broken.docx', utf8('PK not really a zip'))).rejects.toBeInstanceOf(
      DocumentError
    )
  })

  it('accepts pasted text', () => {
    expect(pastedDocument('', '  Hello  \n\n\n\nWorld ')).toEqual({
      name: 'Pasted text',
      type: 'text',
      text: 'Hello\n\nWorld'
    })
    expect(() => pastedDocument('x', '   ')).toThrow('empty')
    expect(tidyText('a \t\nb')).toBe('a\nb')
  })
})
