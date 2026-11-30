import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { AnswerEntry, AnswerState } from '@shared/assist'
import type { ShortcutsState } from '@shared/shortcuts'
import { bridge } from '../../lib/bridge'
import { currentIndex, pendingQuestion, useAnswersStore } from '../../stores/answers'
import { AttachmentChip } from '../Attachments'
import { CopyButton } from './CopyButton'
import { AnswerMarkdown } from './Markdown'

const STATE_UI: Record<AnswerState, { label: string; dot: string }> = {
  thinking: { label: 'Thinking…', dot: 'bg-amber-400 animate-pulse' },
  streaming: { label: 'Answering', dot: 'bg-emerald-400' },
  done: { label: 'Done', dot: 'bg-neutral-500' },
  cancelled: { label: 'Stopped', dot: 'bg-neutral-500' },
  error: { label: 'Error', dot: 'bg-red-500' }
}

const isActive = (e: AnswerEntry | undefined) => e?.state === 'thinking' || e?.state === 'streaming'

/** The binding currently registered for Assist, e.g. "Ctrl+Enter". */
function useAssistShortcut(): string {
  const [accelerator, setAccelerator] = useState('Ctrl+Enter')
  useEffect(() => {
    const read = (state: ShortcutsState) => {
      const status = state.status.assist
      if ('accelerator' in status) setAccelerator(status.accelerator)
    }
    void bridge()
      .invoke('shortcuts:get')
      .then(read)
      .catch(() => {})
    return bridge().on('shortcuts:changed', read)
  }, [])
  return accelerator
}

function ActionButton({
  onClick,
  disabled,
  title,
  children,
  tone = 'default'
}: {
  onClick: () => void
  disabled?: boolean
  title?: string
  children: ReactNode
  tone?: 'default' | 'stop'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`no-drag rounded-md px-2 py-1 text-[11px] font-medium disabled:opacity-35 ${
        tone === 'stop'
          ? 'bg-red-500/20 text-red-200 hover:bg-red-500/30'
          : 'text-neutral-300 hover:bg-white/10 hover:text-neutral-100'
      }`}
    >
      {children}
    </button>
  )
}

/**
 * Follows the bottom while text streams in, unless the user scrolled up to read. A different
 * answer coming into view starts following again.
 */
function useStickToBottom(id: string | undefined, length: number) {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const shownId = useRef(id)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (shownId.current !== id) {
      shownId.current = id
      stick.current = true
    }
    if (stick.current) el.scrollTop = el.scrollHeight
  }, [id, length])
  const onScroll = useCallback(() => {
    const el = ref.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
  }, [])
  return [ref, onScroll] as const
}

/**
 * The latest detected question as a chip, until an answer newer than it exists. With Auto
 * Answer on it's answered right away, so the chip only shows when Auto Answer is off (or a
 * question arrived within 5 s of the last auto answer).
 */
function DetectedChip() {
  const detected = useAnswersStore(pendingQuestion)
  if (!detected) return null
  return (
    <button
      type="button"
      onClick={() =>
        void bridge().invoke('assist:run', { question: detected.question, source: 'detected' })
      }
      title={detected.question}
      className="no-drag group flex items-start gap-2 rounded-md border border-sky-400/25 bg-sky-400/10 px-2 py-1.5 text-left text-[11px] leading-snug hover:bg-sky-400/20"
    >
      <span className="line-clamp-2 flex-1 text-sky-100">{detected.question}</span>
      <span className="shrink-0 font-medium text-sky-300 group-hover:text-sky-200">
        Answer this →
      </span>
    </button>
  )
}

export function AnswerTab() {
  const entries = useAnswersStore((s) => s.entries)
  const index = useAnswersStore(currentIndex)
  const step = useAnswersStore((s) => s.step)
  const entry = entries[index]
  const newest = entries[entries.length - 1]
  const shortcut = useAssistShortcut()
  const [scrollRef, onScroll] = useStickToBottom(entry?.id, entry?.text.length ?? 0)

  // ← / → browse the history while the overlay has focus (not while typing).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea')) return
      if (event.key === 'ArrowLeft') step(-1)
      else if (event.key === 'ArrowRight') step(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step])

  if (!entry) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <DetectedChip />
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-neutral-500">
          Press {shortcut} to answer what&apos;s being asked,
          <br />
          or type a question below.
        </div>
      </div>
    )
  }

  const ui = STATE_UI[entry.state]
  const regenerate = (adjust?: 'shorter' | 'longer') =>
    void bridge().invoke('assist:regenerate', { id: entry.id, adjust })

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <DetectedChip />
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] text-neutral-400" role="status">
          <span className={`h-2 w-2 rounded-full ${ui.dot}`} aria-hidden />
          {ui.label}
          {entry.coding && (
            <span className="rounded bg-violet-400/20 px-1 text-[10px] text-violet-200">
              {entry.coding === 'system-design' ? 'system design' : 'coding'}
            </span>
          )}
          {entry.source === 'auto' && (
            <span className="rounded bg-white/10 px-1 text-[10px] text-neutral-300">auto</span>
          )}
        </span>
        {entries.length > 1 && (
          <span className="flex items-center gap-0.5 text-[11px] text-neutral-500">
            <ActionButton
              onClick={() => step(-1)}
              disabled={index === 0}
              title="Previous answer (←)"
            >
              ‹
            </ActionButton>
            <span className="tabular-nums">
              {index + 1}/{entries.length}
            </span>
            <ActionButton
              onClick={() => step(1)}
              disabled={index === entries.length - 1}
              title="Next answer (→)"
            >
              ›
            </ActionButton>
          </span>
        )}
      </div>

      <p
        className="line-clamp-2 text-[11px] leading-snug text-neutral-500"
        title={entry.question ?? undefined}
      >
        {entry.action ?? entry.question ?? 'No question detected: suggesting what to say next.'}
      </p>
      {entry.attachments?.length ? (
        <div className="overlay-scroll flex shrink-0 gap-1 overflow-x-auto pb-0.5">
          {entry.attachments.map((info) => (
            <AttachmentChip key={info.id} info={info} large />
          ))}
        </div>
      ) : null}

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="overlay-scroll min-h-0 flex-1 overflow-y-auto pr-1 text-body leading-relaxed text-neutral-100"
      >
        {entry.text ? (
          <AnswerMarkdown text={entry.text} />
        ) : entry.state === 'thinking' ? (
          <p className="text-xs text-neutral-500">Reading the conversation…</p>
        ) : null}
        {entry.state === 'error' && (
          <p className="mt-2 rounded-md bg-red-500/15 px-2 py-1.5 text-xs text-red-200">
            {entry.error}
          </p>
        )}
      </div>

      <div className="flex items-center gap-1 border-t border-white/5 pt-1.5">
        {isActive(newest) ? (
          <ActionButton tone="stop" onClick={() => void bridge().invoke('assist:stop')}>
            Stop
          </ActionButton>
        ) : (
          <ActionButton
            onClick={() => regenerate()}
            title="Answer again from the same conversation"
          >
            Regenerate
          </ActionButton>
        )}
        <ActionButton onClick={() => regenerate('shorter')} disabled={entry.length === 'short'}>
          Shorter
        </ActionButton>
        <ActionButton onClick={() => regenerate('longer')} disabled={entry.length === 'long'}>
          Longer
        </ActionButton>
        <CopyButton text={entry.text} label="Copy answer" className="ml-auto" />
      </div>
    </div>
  )
}
