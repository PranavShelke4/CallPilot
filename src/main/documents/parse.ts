/**
 * Text from uploaded documents: PDF (pdf-parse), DOCX (mammoth), TXT/MD and other text files,
 * or pasted text. Pure Node, so it can be tested.
 */
import { extensionOf, TEXT_EXTENSIONS } from '@shared/attachments'

export class DocumentError extends Error {}

export type DocumentType = 'pdf' | 'docx' | 'text'

export interface ParsedDocument {
  name: string
  type: DocumentType
  text: string
}

/** Collapses runs of blank lines and trailing spaces left by extraction. */
export function tidyText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const isPdf = (b: Uint8Array) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46
const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b

async function pdfText(name: string, data: Uint8Array): Promise<string> {
  const { PDFParse } = await import('pdf-parse')
  const parser = new PDFParse({ data: Buffer.from(data) })
  try {
    const result = await parser.getText()
    return result.text
  } catch (error) {
    const msg = String(error)
    throw new DocumentError(
      /password/i.test(msg) ? `${name} is password-protected` : `${name} isn't a readable PDF`
    )
  } finally {
    await parser.destroy().catch(() => {})
  }
}

async function docxText(name: string, data: Uint8Array): Promise<string> {
  const mammoth = await import('mammoth')
  try {
    const result = await mammoth.extractRawText({ buffer: Buffer.from(data) })
    return result.value
  } catch {
    throw new DocumentError(`${name} isn't a readable Word document`)
  }
}

/** Extracts the text of a document; throws DocumentError with a message for the user. */
export async function parseDocument(name: string, data: Uint8Array): Promise<ParsedDocument> {
  const ext = extensionOf(name)
  let type: DocumentType
  let raw: string
  if (isPdf(data)) {
    type = 'pdf'
    raw = await pdfText(name, data)
  } else if (ext === 'docx' && isZip(data)) {
    type = 'docx'
    raw = await docxText(name, data)
  } else if (TEXT_EXTENSIONS.has(ext) || ext === '') {
    type = 'text'
    try {
      raw = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^\uFEFF/, '')
    } catch {
      throw new DocumentError(`${name} isn't a UTF-8 text file`)
    }
  } else if (ext === 'doc') {
    throw new DocumentError(`${name}: old .doc files aren't supported; save it as .docx or PDF`)
  } else {
    throw new DocumentError(`${name}: use PDF, DOCX, TXT or Markdown`)
  }
  const text = tidyText(raw)
  if (!text) throw new DocumentError(`${name} has no text (a scanned PDF needs OCR first)`)
  return { name, type, text }
}

/** Pasted text as a document. */
export function pastedDocument(name: string, text: string): ParsedDocument {
  const tidy = tidyText(text)
  if (!tidy) throw new DocumentError('The pasted text is empty')
  return { name: name.trim() || 'Pasted text', type: 'text', text: tidy }
}
