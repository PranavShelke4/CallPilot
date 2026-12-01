/**
 * The answer panel (SPEC B3).
 *
 *   Header  [‹ Back Ctrl Alt ←] 2/5 [Next Ctrl Alt → ›]   ⚡ 840 ms   [Clear Ctrl Alt ⌫] [↗]
 *   Body    💬 the question … [Copy]
 *           the answer: streaming markdown (first line larger), code (Shiki + copy), Mermaid
 *   Footer  [Answer] 14:02  👍 👎   Expand · Deeper · Shorter            [jargon chips]
 *
 * States: empty, thinking, draft (dimmed, pulsing tag), streaming, done, error (inline retry).
 * Tokens reach the store in animation-frame batches and only the last markdown block is
 * re-parsed while they stream (Markdown.tsx).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AnswerEntry, AnswerKind } from '@shared/assist'
import type { ShortcutAction, ShortcutsState } from '@shared/shortcuts'
import { cx, KeyCap, Spinner } from '@ui'
import { bridge } from '../../lib/bridge'
import { currentIndex, pendingQuestion, useAnswersStore } from '../../stores/answers'
import { AttachmentChip } from '../Attachments'
import { CopyButton } from './CopyButton'
import { jargonTerms } from './jargon'
import { AnswerMarkdown } from './Markdown'
import { firstLineReady } from './answerUtils'

const PLATFORM: 'darwin' | 'win32' = navigator.userAgent.includes('Mac') ? 'darwin' : 'win32'

const isActive = (e: AnswerEntry | undefined) => e?.state === 'thinking' || e?.state === 'streaming'

/** Answers whose first line was reported as painted (once each). */
const firstLineReported = new Set<string>()

/**
 * Tells main when the answer's first line is painted (latency_json first_line_rendered and the
 * ⚡ badge): after the frame that shows it.
 */
function useFirstLineReport(entry: AnswerEntry | undefined): void {
  const ready = !!entry && firstLineReady(entry.text, entry.state)
  const id = entry?.id
  useEffect(() => {
    if (!ready || !id || firstLineReported.has(id)) return
    firstLineReported.add(id)
    requestAnimationFrame(() =>
      setTimeout(() => {
        void bridge()
          .invoke('assist:rendered', { id, at: Date.now() })
          .catch(() => {})
      }, 0)
    )
  }, [ready, id])
}

function useShortcutMap(): (action: ShortcutAction) => string | null {
  const [state, setState] = useState<ShortcutsState | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('shortcuts:get')
      .then(setState)
      .catch(() => {})
    return bridge().on('shortcuts:changed', setState)
  }, [])
  return (action) => {
    const s = state?.status[action]
    if (s && (s.state === 'registered' || s.state === 'fallback')) return s.accelerator
    return state?.bindings[action] ?? null
  }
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

function HeaderButton({
  children,
  onClick,
  disabled,
  title,
  active
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  title: string
  active?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={cx(
        'no-drag inline-flex h-7 shrink-0 items-center gap-1.5 rounded-pill px-2 text-[11px] font-medium text-neutral-300 hover:bg-white/10 hover:text-neutral-100 disabled:opacity-35 disabled:hover:bg-transparent',
        active && 'bg-white/15 text-neutral-100'
      )}
    >
      {children}
    </button>
  )
}

/** ⚡ ms from the end of the question to the first token: green < 1 s, amber < 2 s, red. */
function LatencyBadge({ ms }: { ms: number | undefined }) {
  if (ms === undefined) return null
  const tone =
    ms < 1000
      ? 'bg-emerald-400/15 text-emerald-300'
      : ms < 2000
        ? 'bg-amber-400/15 text-amber-300'
        : 'bg-red-500/15 text-red-300'
  return (
    <span
      className={cx('rounded-pill px-2 py-0.5 text-[11px] font-medium tabular-nums', tone)}
      title="From the end of their speech to the answer's first line on screen"
    >
      ⚡ {ms.toLocaleString()} ms
    </span>
  )
}

const KIND_TAG: Record<AnswerKind, { label: string; className: string }> = {
  bank: { label: 'Bank ⚡', className: 'bg-emerald-400/15 text-emerald-200' },
  draft: { label: 'Draft', className: 'bg-amber-400/15 text-amber-200 animate-pulse' },
  answer: { label: 'Answer', className: 'bg-white/10 text-neutral-200' },
  deep: { label: 'Deep', className: 'bg-violet-400/20 text-violet-200' }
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

/**
 * A quality-lane answer streaming under the fast one (coding / system design questions, or
 * depth Expert), after a "Deeper" divider.
 */
function DeeperSection({ entry }: { entry: AnswerEntry }) {
  // Coding / system design: the quality lane's full answer under the fast lane's approach.
  const label =
    entry.coding === 'coding' ? 'Code' : entry.coding === 'system-design' ? 'Full design' : 'Deeper'
  return (
    <section aria-label={`${label} answer`} className="mt-3">
      <div className="mb-2 flex items-center gap-2 text-[11px] font-medium text-violet-200">
        <span className="h-px flex-1 bg-violet-400/30" />
        {label}
        {isActive(entry) && <Spinner size={10} />}
        <span className="h-px flex-1 bg-violet-400/30" />
      </div>
      {entry.text ? (
        <AnswerMarkdown text={entry.text} streaming={isActive(entry)} />
      ) : entry.state === 'thinking' ? (
        <p className="text-xs text-neutral-500">Working out the details…</p>
      ) : null}
      {entry.state === 'error' && (
        <p role="alert" className="mt-1 text-xs text-red-200">
          {entry.error}
        </p>
      )}
    </section>
  )
}

const ChatIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width={14}
    height={14}
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinejoin="round"
    aria-hidden
    className="mt-0.5 shrink-0 text-neutral-500"
  >
    <path d="M4 5h16v11H9l-5 4z" />
  </svg>
)

function FooterButton({
  children,
  onClick,
  disabled,
  title,
  active
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  title?: string
  active?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      className={cx(
        'no-drag rounded-md px-2 py-1 text-[11px] font-medium text-neutral-300 hover:bg-white/10 hover:text-neutral-100 disabled:opacity-35',
        active && 'bg-white/15 text-neutral-100'
      )}
    >
      {children}
    </button>
  )
}

export function AnswerTab() {
  const entries = useAnswersStore((s) => s.entries)
  const children = useAnswersStore((s) => s.children)
  const index = useAnswersStore(currentIndex)
  const step = useAnswersStore((s) => s.step)
  const cleared = useAnswersStore((s) => s.cleared)
  const clear = useAnswersStore((s) => s.clear)
  const entry = cleared ? undefined : entries[index]
  const newest = entries[entries.length - 1]
  const keyFor = useShortcutMap()
  const [tall, setTall] = useState(false)
  // Follows the answer and the Deeper answer streaming under it.
  const deeperLength = entry ? (children[entry.id]?.text.length ?? 0) : 0
  useFirstLineReport(entry)
  const [scrollRef, onScroll] = useStickToBottom(
    entry?.id,
    (entry?.text.length ?? 0) + deeperLength
  )

  // Global shortcuts (Ctrl+Alt+← / → / Backspace) and ← / → while the overlay has focus.
  useEffect(
    () =>
      bridge().on('shortcut:action', ({ action }) => {
        if (action === 'answerPrev') step(-1)
        else if (action === 'answerNext') step(1)
        else if (action === 'scrollAnswerUp' || action === 'scrollAnswerDown') {
          const el = scrollRef.current
          if (!el) return
          const by = Math.round(el.clientHeight * 0.6) * (action === 'scrollAnswerUp' ? -1 : 1)
          el.scrollBy({ top: by, behavior: 'smooth' })
        } else if (action === 'clearAnswer') clear()
      }),
    [step, clear, scrollRef]
  )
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

  const doneText = entry?.state === 'done' ? entry.text : ''
  const jargon = useMemo(() => (doneText ? jargonTerms(doneText) : []), [doneText])

  const keycap = (action: ShortcutAction) => {
    const acc = keyFor(action)
    return acc ? <KeyCap shortcut={acc} platform={PLATFORM} /> : null
  }
  const regenerate = (adjust?: 'shorter' | 'longer' | 'deeper' | 'expand') =>
    entry &&
    void bridge()
      .invoke('assist:regenerate', { id: entry.id, adjust })
      .catch(() => {})
  const shortcutHint = (action: ShortcutAction) => {
    const acc = keyFor(action)
    return acc ? ` (${acc.replace('CommandOrControl', PLATFORM === 'darwin' ? '⌘' : 'Ctrl')})` : ''
  }
  const rate = (value: 1 | -1) =>
    entry &&
    void bridge()
      .invoke('assist:rate', { id: entry.id, rating: entry.rating === value ? null : value })
      .catch(() => {})
  const popOut = () => {
    const next = !tall
    setTall(next)
    void bridge()
      .invoke('overlay:setTall', { tall: next })
      .then(setTall)
      .catch(() => {})
  }

  const header = (
    <div className="flex items-center gap-1">
      <HeaderButton
        onClick={() => step(-1)}
        disabled={!entry || index === 0}
        title="Previous answer"
      >
        ‹ Back {keycap('answerPrev')}
      </HeaderButton>
      <span className="min-w-9 text-center text-[11px] text-neutral-400 tabular-nums">
        {entries.length ? `${Math.min(index + 1, entries.length)}/${entries.length}` : '0/0'}
      </span>
      <HeaderButton
        onClick={() => step(1)}
        disabled={!entry || index >= entries.length - 1}
        title="Next answer"
      >
        Next {keycap('answerNext')} ›
      </HeaderButton>
      <span className="ml-1">
        <LatencyBadge ms={entry?.latencyMs} />
      </span>
      <span className="flex-1" />
      <HeaderButton onClick={clear} disabled={!entry} title="Clear the answer">
        Clear {keycap('clearAnswer')}
      </HeaderButton>
      <HeaderButton
        onClick={popOut}
        title={tall ? 'Back to normal size' : 'Pop out (70% of the screen height)'}
        active={tall}
      >
        ↗
      </HeaderButton>
    </div>
  )

  if (!entry) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {header}
        <DetectedChip />
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-neutral-500">
          Listening… answers appear here
        </div>
      </div>
    )
  }

  const tag = KIND_TAG[entry.kind ?? 'answer']
  const draft = entry.kind === 'draft'
  const deeper = children[entry.id]
  const time = new Date(entry.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  })
  const questionText = entry.action ?? entry.question

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5" aria-busy={isActive(entry)}>
      {header}
      <DetectedChip />

      <div className="flex items-start gap-2 text-[12px] leading-snug text-neutral-400">
        <ChatIcon />
        <p className="line-clamp-2 flex-1" title={questionText ?? undefined}>
          {questionText ?? 'No question detected: suggesting what to say next.'}
        </p>
        {questionText && <CopyButton text={questionText} label="Copy" />}
      </div>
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
        className={cx(
          'overlay-scroll min-h-0 flex-1 overflow-y-auto pr-1 text-body leading-relaxed text-neutral-100 transition-opacity',
          draft && 'opacity-60'
        )}
      >
        {entry.text ? (
          <AnswerMarkdown text={entry.text} streaming={isActive(entry)} />
        ) : entry.state === 'thinking' ? (
          <p className="flex items-center gap-2 text-xs text-neutral-500">
            <Spinner size={12} /> Reading the conversation…
          </p>
        ) : null}
        {entry.state === 'error' && (
          <div
            role="alert"
            className="mt-2 flex items-center gap-2 rounded-md bg-red-500/15 px-2 py-1.5 text-xs text-red-200"
          >
            <span className="flex-1">{entry.error}</span>
            <button
              type="button"
              onClick={() => regenerate()}
              className="no-drag rounded px-2 py-0.5 font-medium text-red-100 hover:bg-red-500/25"
            >
              Retry
            </button>
          </div>
        )}
        {deeper && <DeeperSection entry={deeper} />}
      </div>

      <div className="flex flex-wrap items-center gap-1 border-t border-white/5 pt-1.5">
        <span className={cx('rounded-pill px-2 py-0.5 text-[10px] font-semibold', tag.className)}>
          {tag.label}
        </span>
        <span className="px-1 text-[11px] text-neutral-500 tabular-nums">{time}</span>
        <FooterButton
          onClick={() => rate(1)}
          title="Good answer (saved for your voice profile)"
          active={entry.rating === 1}
          disabled={isActive(entry)}
        >
          👍
        </FooterButton>
        <FooterButton
          onClick={() => rate(-1)}
          title="Not like me (saved for your voice profile)"
          active={entry.rating === -1}
          disabled={isActive(entry)}
        >
          👎
        </FooterButton>
        <span className="mx-1 h-4 w-px bg-white/10" />
        {isActive(newest) ? (
          <FooterButton onClick={() => void bridge().invoke('assist:stop')} title="Stop">
            Stop
          </FooterButton>
        ) : null}
        <FooterButton
          onClick={() => regenerate('expand')}
          disabled={isActive(entry) || !entry.text.trim()}
          title={`2–3 more points or an example, added to this answer${shortcutHint('expandAnswer')}`}
        >
          Expand
        </FooterButton>
        <FooterButton
          onClick={() => regenerate('deeper')}
          disabled={isActive(entry) && (entry.lane ?? 'quality') === 'quality'}
          title={`Senior-level depth: trade-offs, numbers, edge cases, below this answer${shortcutHint('deeperAnswer')}`}
        >
          Deeper
        </FooterButton>
        <FooterButton
          onClick={() => regenerate('shorter')}
          disabled={isActive(entry) || !entry.text.trim()}
          title="Rewrite as one sentence + 2 bullets"
        >
          Shorter
        </FooterButton>
        <CopyButton text={entry.text} label="Copy answer" className="ml-auto" />
      </div>
      {jargon.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Terms in this answer">
          {jargon.map((term) => (
            <button
              key={term}
              type="button"
              title={`Explain ${term} briefly`}
              onClick={() =>
                void bridge().invoke('assist:run', {
                  question: `Briefly explain "${term}" as used in your last answer.`,
                  source: 'ask'
                })
              }
              className="no-drag rounded-pill bg-sky-400/15 px-2 py-0.5 text-[11px] text-sky-200 hover:bg-sky-400/25"
            >
              {term}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
