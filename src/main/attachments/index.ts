/**
 * Attachments: files dropped on the overlay wait here ("pending") until the next request
 * takes them; screenshots are created here and sent straight away. Everything stays in
 * memory (screenshots are written to disk only with "Save screenshots" on).
 */
import { randomUUID } from 'node:crypto'
import { nativeImage, type NativeImage } from 'electron'
import {
  IMAGE_JPEG_QUALITY,
  IMAGE_MAX_SIDE,
  MAX_DROP_FILES,
  type AttachmentInfo
} from '@shared/attachments'
import { IpcChannels } from '@shared/ipc'
import { createLogger } from '../logger'
import { sendToOverlay } from '../windows'
import { AttachmentError, decodeText, detectKind, firstPdfPages, fitWithin } from './process'

export { AttachmentError } from './process'

const log = createLogger('attachments')

/** An attachment with its data (main only). */
export interface Attachment {
  info: AttachmentInfo
  /** JPEG, already downscaled. */
  image?: Buffer | undefined
  /** PDF (first pages only). */
  pdf?: Buffer | undefined
  text?: string | undefined
  screenshot?: boolean | undefined
}

const THUMB_SIDE = 320

let pending: Attachment[] = []

function broadcast(): void {
  sendToOverlay(
    IpcChannels.events.AttachmentsChanged,
    pending.map((a) => ({ ...a.info }))
  )
}

/** Downscaled JPEG plus a small thumbnail (data URL) for the overlay. */
export function encodeImage(image: NativeImage): { jpeg: Buffer; thumbnail: string } {
  const size = image.getSize()
  const fit = fitWithin(size.width, size.height, IMAGE_MAX_SIDE)
  const scaled = fit.width === size.width ? image : image.resize({ ...fit, quality: 'best' })
  const thumbSize = fitWithin(fit.width, fit.height, THUMB_SIDE)
  const thumb = scaled.resize({ ...thumbSize, quality: 'good' })
  return {
    jpeg: scaled.toJPEG(IMAGE_JPEG_QUALITY),
    thumbnail: `data:image/jpeg;base64,${thumb.toJPEG(70).toString('base64')}`
  }
}

/** Builds an attachment from a file's bytes; throws AttachmentError with a user message. */
export async function createAttachment(name: string, bytes: Uint8Array): Promise<Attachment> {
  const kind = detectKind(name, bytes)
  const id = randomUUID()
  if (kind === 'image') {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes))
    if (image.isEmpty()) throw new AttachmentError(`${name} couldn't be read as an image`)
    const { jpeg, thumbnail } = encodeImage(image)
    return { info: { id, kind, name, bytes: jpeg.length, thumbnail }, image: jpeg }
  }
  if (kind === 'pdf') {
    const { data, sent, total } = await firstPdfPages(name, bytes)
    return { info: { id, kind, name, bytes: data.length, pages: { sent, total } }, pdf: data }
  }
  const { text, truncated } = decodeText(name, bytes)
  return { info: { id, kind, name, bytes: text.length, truncated }, text }
}

/** Adds a dropped file to the pending list. */
export async function addPendingAttachment(
  name: string,
  bytes: Uint8Array
): Promise<AttachmentInfo> {
  if (pending.length >= MAX_DROP_FILES) {
    throw new AttachmentError(`Up to ${MAX_DROP_FILES} files can be attached at once`)
  }
  const attachment = await createAttachment(name, bytes)
  pending.push(attachment)
  log.info(`Attached a ${attachment.info.kind} (${Math.round(attachment.info.bytes / 1024)} KB)`)
  broadcast()
  return { ...attachment.info }
}

/** Adds an already-processed attachment (e.g. a screenshot) to the pending list. */
export function queueAttachment(attachment: Attachment): number {
  if (pending.length >= MAX_DROP_FILES) {
    throw new AttachmentError(`Up to ${MAX_DROP_FILES} files can be attached at once`)
  }
  pending.push(attachment)
  broadcast()
  return pending.length
}

export function removePendingAttachment(id: string): void {
  pending = pending.filter((a) => a.info.id !== id)
  broadcast()
}

export function listPendingAttachments(): AttachmentInfo[] {
  return pending.map((a) => ({ ...a.info }))
}

/** Hands the pending attachments to a request and clears the list. */
export function takePendingAttachments(): Attachment[] {
  const taken = pending
  pending = []
  if (taken.length) broadcast()
  return taken
}

/** New session: drop anything still pending. */
export function clearPendingAttachments(): void {
  if (!pending.length) return
  pending = []
  broadcast()
}
