import { MAX_DROP_FILES, maxBytesFor } from '@shared/attachments'
import { bridge } from '../lib/bridge'
import { useAnswersStore } from '../stores/answers'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

export const kb = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`

/** Reads dropped files and hands them to main (which checks and converts them). */
export async function attachFiles(files: File[]): Promise<void> {
  const { setAttachError } = useAnswersStore.getState()
  setAttachError(null)
  const room = MAX_DROP_FILES - useAnswersStore.getState().pending.length
  if (files.length > room) {
    setAttachError(`Up to ${MAX_DROP_FILES} files can be attached at once`)
    files = files.slice(0, Math.max(0, room))
  }
  for (const file of files) {
    if (file.size > maxBytesFor(file.name)) {
      setAttachError(`${file.name} is too large (limit ${kb(maxBytesFor(file.name))})`)
      continue
    }
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      await bridge().invoke('attachments:add', { name: file.name, data })
    } catch (error) {
      setAttachError(message(error))
    }
  }
}
