/** Surfaces, keycaps, status and progress. */
import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from './cx'
import { keyCapLabels, type KeyPlatform } from './keys'

// --- GlassPanel ---------------------------------------------------------------------------

export interface GlassPanelProps extends HTMLAttributes<HTMLDivElement> {
  /** Denser glass for popovers and toasts. */
  strong?: boolean
  padded?: boolean
}

/** Soft frosted panel: the overlay's base surface. */
export function GlassPanel({ strong, padded = true, className, ...rest }: GlassPanelProps) {
  return (
    <div
      className={cx(
        'rounded-panel border border-glass-border text-fg shadow-glass',
        strong ? 'bg-glass-strong backdrop-blur-strong' : 'bg-glass backdrop-blur-glass',
        padded && 'p-4',
        className
      )}
      {...rest}
    />
  )
}

// --- Card ---------------------------------------------------------------------------------

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode
  description?: ReactNode
  /** Buttons on the right of the title. */
  actions?: ReactNode
}

/** Opaque surface with an optional title row. */
export function Card({ title, description, actions, className, children, ...rest }: CardProps) {
  return (
    <section
      className={cx('rounded-card border border-glass-border bg-surface p-4 text-fg', className)}
      {...rest}
    >
      {(title || actions) && (
        <header className="mb-3 flex items-start justify-between gap-3">
          <div>
            {title && <h3 className="text-title font-semibold">{title}</h3>}
            {description && <p className="mt-0.5 text-label text-muted">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  )
}

// --- KeyCap -------------------------------------------------------------------------------

export interface KeyCapProps {
  /** "CommandOrControl+Shift+Enter", or already-split text like "Ctrl ⇧ ↵". */
  shortcut: string
  platform?: KeyPlatform
  size?: 'sm' | 'md'
  className?: string | undefined
}

/** A shortcut as light-grey key boxes: [Ctrl] [⇧] [↵]. */
export function KeyCap({ shortcut, platform = 'win32', size = 'sm', className }: KeyCapProps) {
  const keys = keyCapLabels(shortcut, platform)
  if (keys.length === 0) return null
  return (
    <span className={cx('inline-flex items-center gap-0.5', className)} aria-label={shortcut}>
      {keys.map((k, i) => (
        <kbd
          key={i}
          aria-hidden
          className={cx(
            'inline-flex items-center justify-center rounded-key border border-keycap-border bg-keycap font-ui font-medium text-keycap-fg shadow-key',
            size === 'sm'
              ? 'h-[1.55em] min-w-[1.45em] px-[0.3em] text-caption'
              : 'h-[1.8em] min-w-[1.8em] px-1.5 text-label'
          )}
        >
          {k}
        </kbd>
      ))}
    </span>
  )
}

// --- StatusDot ----------------------------------------------------------------------------

/** recording: red (a source is being captured) · reconnecting: amber. */
export type StatusTone =
  'idle' | 'listening' | 'thinking' | 'recording' | 'reconnecting' | 'success' | 'warning' | 'error'

const DOT: Record<StatusTone, string> = {
  idle: 'bg-subtle',
  listening: 'bg-success',
  thinking: 'bg-warning',
  recording: 'bg-danger',
  reconnecting: 'bg-warning',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-danger'
}

export interface StatusDotProps {
  tone: StatusTone
  /** Shown next to the dot (and read by screen readers). */
  label?: string
  /** Pulsing ring (on by default while listening or thinking). */
  pulse?: boolean
  className?: string
}

export function StatusDot({ tone, label, pulse, className }: StatusDotProps) {
  const pulsing = pulse ?? (tone === 'listening' || tone === 'thinking' || tone === 'reconnecting')
  return (
    <span className={cx('inline-flex items-center gap-1.5', className)} role="status">
      <span className="relative inline-flex h-2 w-2">
        {pulsing && (
          <span
            className={cx(
              'cp-animate absolute inset-0 animate-ping rounded-full opacity-60',
              DOT[tone]
            )}
          />
        )}
        <span className={cx('relative inline-flex h-2 w-2 rounded-full', DOT[tone])} />
      </span>
      {label ? (
        <span className="text-caption text-muted">{label}</span>
      ) : (
        <span className="sr-only">{tone}</span>
      )}
    </span>
  )
}

// --- Spinner ------------------------------------------------------------------------------

export function Spinner({
  size = 16,
  label = 'Loading',
  className
}: {
  size?: number
  label?: string
  className?: string
}) {
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={cx('cp-animate animate-spin text-muted', className)}
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="3"
      />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  )
}

// --- LevelMeter ---------------------------------------------------------------------------

export interface LevelMeterProps {
  /** 0..1 audio level. Leave out for the idle "listening" animation. */
  level?: number
  /** 3 to 5 bars. */
  bars?: 3 | 4 | 5
  /** Off: flat, dimmed bars. */
  active?: boolean
  label?: string
  className?: string
}

/** Animated bars: live level when `level` is given, a soft wave otherwise. */
export function LevelMeter({ level, bars = 4, active = true, label, className }: LevelMeterProps) {
  const lit = level === undefined ? bars : Math.round(Math.min(1, Math.max(0, level)) * bars)
  return (
    <span
      className={cx('inline-flex h-4 items-end gap-[2px]', className)}
      role="meter"
      aria-label={label ?? 'Audio level'}
      aria-valuemin={0}
      aria-valuemax={1}
      aria-valuenow={active ? (level ?? 0) : 0}
    >
      {Array.from({ length: bars }, (_, i) => {
        const height = `${40 + (60 * (i + 1)) / bars}%`
        const on = active && i < lit
        return (
          <span
            key={i}
            className={cx(
              'w-[3px] origin-bottom rounded-full transition-[background-color,opacity] duration-150',
              on ? 'bg-success' : 'bg-subtle opacity-40',
              active && level === undefined && 'cp-animate'
            )}
            style={{
              height,
              ...(active && level === undefined
                ? { animation: `cp-level 1.1s ease-in-out ${i * 0.12}s infinite` }
                : {})
            }}
          />
        )
      })}
    </span>
  )
}
