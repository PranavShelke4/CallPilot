/** Form controls: Toggle, Segmented, Select, TextArea, KbdRecorder. */
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { acceleratorFromKeyEvent, parseAccelerator } from '@shared/shortcuts'
import { cx } from './cx'
import { KeyCap } from './basics'
import type { KeyPlatform } from './keys'

// --- Toggle -------------------------------------------------------------------------------

export interface ToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: ReactNode
  description?: ReactNode
  disabled?: boolean
  className?: string
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
  className
}: ToggleProps) {
  const id = useId()
  const sw = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'cp-focus relative inline-flex h-5 w-9 shrink-0 items-center rounded-pill transition-colors disabled:cursor-not-allowed disabled:opacity-45',
        checked ? 'bg-accent' : 'bg-keycap'
      )}
    >
      <span
        className={cx(
          'inline-block h-4 w-4 rounded-full bg-white shadow-pop transition-transform',
          checked ? 'translate-x-[18px]' : 'translate-x-0.5'
        )}
      />
    </button>
  )
  if (!label) return <span className={className}>{sw}</span>
  return (
    <div className={cx('flex items-start justify-between gap-4', className)}>
      <label htmlFor={id} className="cursor-pointer">
        <span className="block text-body text-fg">{label}</span>
        {description && <span className="block text-label text-muted">{description}</span>}
      </label>
      {sw}
    </div>
  )
}

// --- Segmented ----------------------------------------------------------------------------

export interface SegmentedOption<T extends string> {
  value: T
  label: ReactNode
  disabled?: boolean
}

export interface SegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  label?: string
  size?: 'sm' | 'md'
  className?: string
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  size = 'md',
  className
}: SegmentedProps<T>) {
  const move = (e: KeyboardEvent, index: number) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    for (let i = 1; i <= options.length; i++) {
      const next = options[(index + step * i + options.length) % options.length]
      if (next && !next.disabled) {
        onChange(next.value)
        break
      }
    }
  }
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx(
        'inline-flex rounded-pill border border-glass-border bg-glass-strong p-0.5',
        className
      )}
    >
      {options.map((o, i) => {
        const selected = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => move(e, i)}
            className={cx(
              'cp-focus rounded-pill font-medium transition-colors disabled:opacity-40',
              size === 'sm' ? 'h-6 px-2.5 text-caption' : 'h-7 px-3 text-label',
              selected ? 'bg-hover text-fg shadow-key' : 'text-muted hover:text-fg'
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

// --- Select -------------------------------------------------------------------------------

export interface SelectProps<T extends string> {
  value: T
  options: readonly { value: T; label: string; disabled?: boolean }[]
  onChange: (value: T) => void
  label?: string
  disabled?: boolean
  className?: string
}

/** Native select (keyboard and screen readers for free), styled. */
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  className
}: SelectProps<T>) {
  return (
    <span className={cx('relative inline-flex', className)}>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as T)}
        className="cp-focus h-8 w-full appearance-none rounded-control border border-glass-border bg-glass-strong py-0 pr-8 pl-3 text-label text-fg disabled:opacity-45"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted"
      >
        <path
          d="M4 6l4 4 4-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    </span>
  )
}

// --- TextArea -----------------------------------------------------------------------------

export interface TextAreaProps {
  value: string
  onChange: (value: string) => void
  maxLength?: number
  label?: string
  placeholder?: string
  rows?: number
  disabled?: boolean
  className?: string
}

/** Text area with a character counter (amber near the limit, red over it). */
export function TextArea({
  value,
  onChange,
  maxLength,
  label,
  placeholder,
  rows = 4,
  disabled,
  className
}: TextAreaProps) {
  const id = useId()
  const near = maxLength !== undefined && value.length >= maxLength * 0.9
  const over = maxLength !== undefined && value.length > maxLength
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      {label && (
        <label htmlFor={id} className="text-label font-medium text-muted">
          {label}
        </label>
      )}
      <textarea
        id={id}
        value={value}
        rows={rows}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={over || undefined}
        aria-describedby={maxLength !== undefined ? `${id}-count` : undefined}
        onChange={(e) => onChange(e.target.value)}
        className={cx(
          'cp-focus w-full resize-y rounded-card border bg-glass-strong px-3 py-2 text-body text-fg placeholder:text-subtle disabled:opacity-45',
          over ? 'border-danger' : 'border-glass-border'
        )}
      />
      {maxLength !== undefined && (
        <span
          id={`${id}-count`}
          className={cx(
            'self-end text-caption tabular-nums',
            over ? 'text-danger' : near ? 'text-warning' : 'text-subtle'
          )}
        >
          {value.length.toLocaleString()} / {maxLength.toLocaleString()}
        </span>
      )}
    </div>
  )
}

// --- KbdRecorder --------------------------------------------------------------------------

export interface KbdRecorderProps {
  /** Electron accelerator, or null for none. */
  value: string | null
  onChange: (accelerator: string | null) => void
  platform?: KeyPlatform
  label?: string
  disabled?: boolean
  className?: string
}

/** Click, then press a shortcut. Esc cancels, Backspace clears. */
export function KbdRecorder({
  value,
  onChange,
  platform = 'win32',
  label = 'Shortcut',
  disabled,
  className
}: KbdRecorderProps) {
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') return stop()
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey) {
      onChange(null)
      return stop()
    }
    const accelerator = acceleratorFromKeyEvent(e.nativeEvent, platform)
    if (!accelerator) return // only modifiers so far
    const parsed = parseAccelerator(accelerator, platform)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    onChange(accelerator)
    stop()
  }
  const stop = () => {
    setRecording(false)
    setError(null)
  }

  return (
    <span className={cx('inline-flex flex-col gap-1', className)}>
      <button
        type="button"
        aria-label={`${label}: ${recording ? 'press keys' : (value ?? 'none')}`}
        disabled={disabled}
        onClick={() => setRecording((r) => !r)}
        onKeyDown={onKeyDown}
        onBlur={stop}
        className={cx(
          'cp-focus inline-flex h-8 min-w-36 items-center justify-center gap-2 rounded-control border px-3 text-label disabled:opacity-45',
          recording
            ? 'border-accent bg-accent/10 text-fg'
            : 'border-glass-border bg-glass-strong text-fg hover:bg-hover'
        )}
      >
        {recording ? (
          <span className="text-muted">Press keys… (Esc to cancel)</span>
        ) : value ? (
          <KeyCap shortcut={value} platform={platform} />
        ) : (
          <span className="text-subtle">Not set</span>
        )}
      </button>
      {error && (
        <span role="alert" className="text-caption text-danger">
          {error}
        </span>
      )}
    </span>
  )
}
