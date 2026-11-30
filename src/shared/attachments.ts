/** Files attached to a request: screenshots, dropped images, PDFs and code/text files. */

export type AttachmentKind = 'image' | 'pdf' | 'text'

/** What the UI sees (main keeps the file data). */
export interface AttachmentInfo {
  id: string
  kind: AttachmentKind
  name: string
  /** Size of what is sent to the model, in bytes. */
  bytes: number
  /** Images: a small JPEG data URL for thumbnails. */
  thumbnail?: string | undefined
  /** PDFs: pages sent / pages in the file. */
  pages?: { sent: number; total: number } | undefined
  /** Text files: cut because the file was too long. */
  truncated?: boolean | undefined
}

/** A screen region in the selection layer's CSS pixels (DIPs of that display). */
export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

export const MAX_DROP_FILES = 5
export const MAX_PDF_BYTES = 20 * 1024 * 1024
export const MAX_PDF_PAGES = 10
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_TEXT_BYTES = 2 * 1024 * 1024
/** Characters of a text file sent to the model (~25k tokens). */
export const MAX_TEXT_CHARS = 100_000
/** Images are downscaled to this many pixels on the long side, JPEG at this quality. */
export const IMAGE_MAX_SIDE = 1600
export const IMAGE_JPEG_QUALITY = 80

/** File extensions accepted as code/text. */
export const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', 'html',
  'htm', 'css', 'scss', 'less', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'java', 'kt', 'kts',
  'scala', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'rb', 'php', 'swift', 'm', 'sql',
  'sh', 'bash', 'zsh', 'ps1', 'bat', 'r', 'lua', 'dart', 'vue', 'svelte', 'graphql', 'gql', 'proto',
  'log', 'env', 'gitignore', 'dockerfile'
]) // prettier-ignore

export function extensionOf(name: string): string {
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? ''
  if (base === 'dockerfile') return 'dockerfile'
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot + 1)
}

/** The upload limit for a file, checked in the overlay before reading it. */
export function maxBytesFor(name: string): number {
  const ext = extensionOf(name)
  if (ext === 'pdf') return MAX_PDF_BYTES
  if (TEXT_EXTENSIONS.has(ext)) return MAX_TEXT_BYTES
  return MAX_IMAGE_BYTES
}

/** Sent from the Ask box when files are attached but no question was typed. */
export const ATTACHMENT_DEFAULT_QUESTION = 'Read the attached file(s) and help me respond.'
