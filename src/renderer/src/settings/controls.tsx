/** Building blocks of the Settings window: rows, search highlight, slider, inline confirm, toast. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { cx, DangerButton, PillButton, Toggle } from '@ui'
import { SAVED_EVENT } from './saved'

/** Wraps every case-insensitive match of the search words in <mark>. */
export function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'))
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-[3px] bg-accent/30 px-px text-fg">
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  )
}

/**
 * One setting: label, a one-line description under it, and the control on the right
 * ('inline') or below ('block').
 */
export function SettingRow({
  id,
  label,
  description,
  words,
  layout,
  keywords,
  children
}: {
  id: string
  label: string
  description: string
  words: string[]
  layout: 'inline' | 'block'
  /** Hidden search words; the ones a search hit only there are shown under the description. */
  keywords?: string
  children: ReactNode
}) {
  const shown = `${label} ${description}`.toLowerCase()
  const hidden = words.length
    ? (keywords ?? '')
        .split(/\s+/)
        .filter(
          (k) => !shown.includes(k.toLowerCase()) && words.some((w) => k.toLowerCase().includes(w))
        )
    : []
  return (
    <div
      id={`row-${id}`}
      data-setting={id}
      className={cx(
        'py-3.5',
        layout === 'inline' ? 'flex items-center justify-between gap-6' : 'flex flex-col gap-3'
      )}
    >
      <div className="min-w-0">
        <p className="text-body font-medium text-fg">
          <Highlight text={label} words={words} />
        </p>
        <p className="mt-0.5 text-label text-muted">
          <Highlight text={description} words={words} />
        </p>
        {hidden.length > 0 && (
          <p className="mt-1 text-caption text-subtle">
            Covers: <Highlight text={[...new Set(hidden)].join(', ')} words={words} />
          </p>
        )}
      </div>
      <div className={cx(layout === 'inline' ? 'shrink-0' : 'min-w-0')}>{children}</div>
    </div>
  )
}

/** A range input with the value shown next to it. */
export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  format,
  label,
  className,
  valueClassName = 'w-14'
}: {
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  format: (value: number) => string
  label: string
  className?: string
  /** Width of the value text (default fits a short number). */
  valueClassName?: string
}) {
  // Local while dragging; saved on release so the store isn't flooded.
  const [draft, setDraft] = useState(value)
  const dragging = useRef(false)
  useEffect(() => {
    if (!dragging.current) setDraft(value)
  }, [value])
  const commit = () => {
    dragging.current = false
    if (draft !== value) onChange(draft)
  }
  return (
    <span className={cx('inline-flex items-center gap-3', className)}>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => {
          dragging.current = true
          setDraft(Number(e.target.value))
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="cp-focus h-1.5 w-44 cursor-pointer accent-[var(--cp-accent)]"
      />
      <span className={cx('text-right text-label text-fg tabular-nums', valueClassName)}>
        {format(draft)}
      </span>
    </span>
  )
}

/** Toggle with the shape the older settings panels expect. */
export function LegacyToggle({
  checked,
  disabled,
  onChange
}: {
  id: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return <Toggle checked={checked} disabled={disabled} onChange={onChange} />
}

/**
 * A destructive action confirmed in place (no dialogs): the first click asks, typing the
 * word (if any) arms it, the second click runs it.
 */
export function InlineConfirm({
  label,
  confirmLabel,
  word,
  onConfirm,
  busy
}: {
  label: string
  confirmLabel: string
  /** Must be typed to arm the button, e.g. DELETE. */
  word?: string
  onConfirm: () => void
  busy?: boolean
}) {
  const [asking, setAsking] = useState(false)
  const [typed, setTyped] = useState('')
  const inputId = useId()
  if (!asking) return <DangerButton label={label} onClick={() => setAsking(true)} disabled={busy} />
  const armed = !word || typed === word
  return (
    <span className="inline-flex items-center gap-2">
      {word && (
        <input
          id={inputId}
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setAsking(false)
              setTyped('')
            }
          }}
          placeholder={`Type ${word}`}
          aria-label={`Type ${word} to confirm`}
          className="cp-focus h-8 w-32 rounded-control border border-danger/50 bg-glass-strong px-2.5 font-mono text-label text-fg placeholder:text-subtle"
        />
      )}
      <DangerButton
        label={confirmLabel}
        disabled={!armed || busy}
        onClick={() => {
          onConfirm()
          setAsking(false)
          setTyped('')
        }}
      />
      <PillButton
        label="Cancel"
        onClick={() => {
          setAsking(false)
          setTyped('')
        }}
      />
    </span>
  )
}

/**
 * Subtle "Saved" toast (bottom right) after any settings or shortcut change made while this
 * window has focus, and after saves that announce themselves (notifySaved()).
 */
export function SavedToast({ on }: { on: (show: (text?: string) => void) => () => void }) {
  const [text, setText] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const show = (t = 'Saved') => {
      setText(t)
      setTick((n) => n + 1)
    }
    const onEvent = (e: Event) => show((e as CustomEvent<string>).detail)
    window.addEventListener(SAVED_EVENT, onEvent)
    const off = on(show)
    return () => {
      window.removeEventListener(SAVED_EVENT, onEvent)
      off()
    }
  }, [on])
  useEffect(() => {
    if (!text) return
    const t = setTimeout(() => setText(null), 1400)
    return () => clearTimeout(t)
  }, [text, tick])
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-5 bottom-5 z-50">
      {text && (
        <span
          key={tick}
          role="status"
          className="cp-animate inline-flex items-center gap-1.5 rounded-pill border border-glass-border bg-glass-strong px-3 py-1.5 text-label text-fg shadow-pop backdrop-blur-strong [animation:cp-toast-in_160ms_ease-out]"
        >
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-success" aria-hidden>
            <path
              d="M3.5 8.5l3 3 6-7"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {text}
        </span>
      )}
    </div>
  )
}

/** Section icons (16 px, stroke). */
const PATHS: Record<string, string> = {
  account: 'M8 8a3 3 0 100-6 3 3 0 000 6zm-5.5 6.5c.6-2.6 2.8-4 5.5-4s4.9 1.4 5.5 4',
  general: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11M5 3v3M10.5 6.5v3M7 10v3',
  appearance: 'M8 2a6 6 0 100 12V2zM8 2a6 6 0 010 12',
  shortcuts: 'M2 4.5h12v7H2zM4.5 7h1M7.5 7h1M10.5 7h1M5 9.5h6',
  audio: 'M8 2a2 2 0 012 2v4a2 2 0 01-4 0V4a2 2 0 012-2zM4 7.5a4 4 0 008 0M8 11.5V14',
  transcription: 'M3 4h10M3 7h10M3 10h6M11 10.5l1.5 1.5 2-2.5',
  ai: 'M8 2l1.5 3.5L13 7l-3.5 1.5L8 12l-1.5-3.5L3 7l3.5-1.5zM12.5 11l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z',
  speed: 'M2.5 11a5.5 5.5 0 1111 0M8 11l3-4',
  keys: 'M10 2.5a3.5 3.5 0 11-3.3 4.6L2.5 11.3V13.5h2.2v-1.5h1.5v-1.5h1.2l.6-.6A3.5 3.5 0 0110 2.5z',
  voice: 'M2 8h1.5M5 5.5v5M8 3v10M11 5.5v5M14 8h-1.5',
  playbooks: 'M3 2.5h7.5L13 5v8.5H3zM5.5 7h5M5.5 9.5h5M5.5 12h3',
  privacy: 'M8 2l5 2v4c0 3-2.2 5.2-5 6-2.8-.8-5-3-5-6V4z',
  stealth: 'M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM2.5 13.5l11-11',
  advanced:
    'M6.5 2.5h3l.4 1.7 1.5.9 1.7-.5 1.5 2.6-1.3 1.2v1.2l1.3 1.2-1.5 2.6-1.7-.5-1.5.9-.4 1.7h-3l-.4-1.7-1.5-.9-1.7.5-1.5-2.6 1.3-1.2V7.4L1.4 6.2l1.5-2.6 1.7.5 1.5-.9zM8 6.3a1.7 1.7 0 100 3.4 1.7 1.7 0 000-3.4z',
  about: 'M8 14A6 6 0 108 2a6 6 0 000 12zM8 7.5V11M8 5h.01'
}

export function SectionIcon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden>
      <path
        d={PATHS[name] ?? PATHS.general}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
