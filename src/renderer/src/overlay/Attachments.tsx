import { FOCUS_ASK_EVENT } from './chatEvents'
import { useEffect, useState, type DragEvent, type ReactNode } from 'react'
import type { AttachmentInfo } from '@shared/attachments'
import { bridge } from '../lib/bridge'
import { useAnswersStore } from '../stores/answers'
import { attachFiles, kb } from './attachFiles'

/** One attachment: a thumbnail for images, a labelled chip for PDFs and text files. */
export function AttachmentChip({
  info,
  onRemove,
  large = false
}: {
  info: AttachmentInfo
  onRemove?: () => void
  large?: boolean
}) {
  const detail =
    info.kind === 'pdf'
      ? info.pages && info.pages.sent < info.pages.total
        ? `PDF · first ${info.pages.sent} of ${info.pages.total} pages`
        : `PDF · ${info.pages?.total ?? '?'} pages`
      : info.kind === 'text'
        ? `${kb(info.bytes)}${info.truncated ? ' · cut off' : ''}`
        : kb(info.bytes)
  return (
    <span
      className="flex max-w-56 shrink-0 items-center gap-1.5 rounded-md border border-white/10 bg-white/5 py-1 pr-1 pl-1 text-[11px] text-neutral-200"
      title={`${info.name} (${detail})`}
    >
      {info.thumbnail ? (
        <img
          src={info.thumbnail}
          alt=""
          className={`${large ? 'h-14' : 'h-7'} rounded-sm object-cover`}
          draggable={false}
        />
      ) : (
        <span className="grid h-7 w-7 place-items-center rounded-sm bg-white/10 text-[9px] font-semibold text-neutral-300 uppercase">
          {info.kind === 'pdf' ? 'PDF' : 'TXT'}
        </span>
      )}
      <span className="min-w-0">
        <span className="block truncate">{info.name}</span>
        <span className="block text-[10px] text-neutral-500">{detail}</span>
      </span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${info.name}`}
          className="no-drag rounded px-1 text-neutral-500 hover:bg-white/10 hover:text-neutral-200"
        >
          ✕
        </button>
      )}
    </span>
  )
}

/** Files waiting for the next request, above the Ask box. */
export function AttachmentTray() {
  const pending = useAnswersStore((s) => s.pending)
  const error = useAnswersStore((s) => s.attachError)
  if (pending.length === 0 && !error) return null
  return (
    <div className="flex flex-col gap-1">
      {pending.length > 0 && (
        <div className="overlay-scroll flex gap-1 overflow-x-auto pb-0.5">
          {pending.map((info) => (
            <AttachmentChip
              key={info.id}
              info={info}
              onRemove={() => void bridge().invoke('attachments:remove', { id: info.id })}
            />
          ))}
        </div>
      )}
      {error && <p className="text-[11px] text-red-300">{error}</p>}
    </div>
  )
}

/** The overlay body as a drop target: images, PDFs and code/text files. */
export function DropZone({ children }: { children: ReactNode }) {
  const [over, setOver] = useState(false)

  // Dropping a file anywhere else must never navigate the window to it.
  useEffect(() => {
    const prevent = (event: Event) => event.preventDefault()
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col gap-2"
      onDragOver={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        // Dropped files go with the next chat message: open it.
        void attachFiles([...event.dataTransfer.files]).then(() =>
          window.dispatchEvent(new Event(FOCUS_ASK_EVENT))
        )
      }}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-xl border-2 border-dashed border-sky-300/60 bg-sky-400/10 text-xs font-medium text-sky-100">
          Drop images, PDFs or code files to attach
        </div>
      )}
    </div>
  )
}
