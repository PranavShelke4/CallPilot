/** Buttons and chips. */
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx } from './cx'
import { KeyCap, Spinner, StatusDot, type StatusTone } from './basics'
import type { KeyPlatform } from './keys'

type ButtonBase = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>

// --- PillButton ---------------------------------------------------------------------------

export interface PillButtonProps extends ButtonBase {
  label: ReactNode
  /** Shortcut shown as keycaps after the label. */
  shortcut?: string
  platform?: KeyPlatform
  icon?: ReactNode
  variant?: 'glass' | 'accent'
  /** Pressed / selected look. */
  active?: boolean
  loading?: boolean
  size?: 'md' | 'lg'
}

const PILL_BASE =
  'cp-focus inline-flex items-center gap-1.5 rounded-pill text-label font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45'
/** md: 32 px · lg: 40 px (the overlay's top bar). */
const PILL_SIZE = { md: 'h-8 px-3.5', lg: 'h-10 px-3' } as const

export function PillButton({
  label,
  shortcut,
  platform,
  icon,
  variant = 'glass',
  active,
  loading,
  size = 'md',
  className,
  disabled,
  type = 'button',
  ...rest
}: PillButtonProps) {
  return (
    <button
      type={type}
      aria-pressed={active}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cx(
        PILL_BASE,
        PILL_SIZE[size],
        variant === 'accent'
          ? 'bg-accent text-accent-fg hover:brightness-110'
          : cx(
              'border border-glass-border text-fg hover:bg-hover',
              active ? 'border-accent/60 bg-accent/20' : 'bg-glass-strong'
            ),
        className
      )}
      {...rest}
    >
      {loading ? <Spinner size={14} /> : icon}
      <span>{label}</span>
      {shortcut && (
        <KeyCap shortcut={shortcut} {...(platform ? { platform } : {})} className="cp-keyhint" />
      )}
    </button>
  )
}

// --- DangerButton -------------------------------------------------------------------------

export interface DangerButtonProps extends ButtonBase {
  label: ReactNode
  shortcut?: string
  platform?: KeyPlatform
  icon?: ReactNode
  /** Quieter outline style (e.g. "Delete" inside a list). */
  subtle?: boolean
  size?: 'md' | 'lg'
}

/** Red pill: End session, delete. */
export function DangerButton({
  label,
  shortcut,
  platform,
  icon,
  subtle,
  size = 'md',
  className,
  type = 'button',
  ...rest
}: DangerButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        PILL_BASE,
        PILL_SIZE[size],
        subtle
          ? 'border border-danger/50 bg-glass-strong text-danger hover:bg-danger/15'
          : 'bg-danger text-danger-fg hover:bg-danger-hover',
        className
      )}
      {...rest}
    >
      {icon}
      <span>{label}</span>
      {shortcut && (
        <KeyCap
          shortcut={shortcut}
          {...(platform ? { platform } : {})}
          className={
            subtle ? undefined : '[&_kbd]:border-white/25 [&_kbd]:bg-white/20 [&_kbd]:text-white'
          }
        />
      )}
    </button>
  )
}

// --- IconButton ---------------------------------------------------------------------------

export interface IconButtonProps extends ButtonBase {
  icon: ReactNode
  /** Accessible name (also the native tooltip unless `title` is set). */
  label: string
  /** Small dot in the corner (e.g. mic live, unread). */
  status?: StatusTone
  active?: boolean
  size?: 'sm' | 'md' | 'lg'
}

export function IconButton({
  icon,
  label,
  status,
  active,
  size = 'md',
  className,
  type = 'button',
  title,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={title ?? label}
      aria-pressed={active}
      className={cx(
        'cp-focus relative inline-flex items-center justify-center rounded-pill text-fg transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'h-7 w-7' : size === 'lg' ? 'h-10 w-10' : 'h-8 w-8',
        active ? 'bg-hover' : 'bg-transparent',
        className
      )}
      {...rest}
    >
      {icon}
      {status && (
        <span className="absolute top-1 right-1">
          <StatusDot tone={status} pulse={false} />
        </span>
      )}
    </button>
  )
}

// --- Chip ---------------------------------------------------------------------------------

export interface ChipProps {
  children: ReactNode
  /** word: plain vocabulary chip · jargon: highlighted term. */
  variant?: 'word' | 'jargon'
  selected?: boolean
  onClick?: () => void
  /** Shows an × that calls this. */
  onRemove?: () => void
  className?: string
}

export function Chip({
  children,
  variant = 'word',
  selected,
  onClick,
  onRemove,
  className
}: ChipProps) {
  const look = cx(
    'inline-flex h-6 items-center gap-1 rounded-pill pr-1 pl-2.5 text-label font-medium',
    !onRemove && 'pr-2.5',
    variant === 'jargon'
      ? 'bg-jargon text-jargon-fg'
      : 'border border-glass-border bg-glass-strong text-fg',
    selected && 'ring-2 ring-focus',
    className
  )
  const content = (
    <>
      {children}
      {onRemove && (
        <span
          role="button"
          tabIndex={0}
          aria-label="Remove"
          onClick={(e) => {
            e.stopPropagation()
            onRemove()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Backspace' || e.key === 'Delete') {
              e.preventDefault()
              onRemove()
            }
          }}
          className="cp-focus inline-flex h-4 w-4 items-center justify-center rounded-pill text-[0.9em] opacity-70 hover:bg-hover hover:opacity-100"
        >
          ×
        </span>
      )}
    </>
  )
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cx('cp-focus', look)}
    >
      {content}
    </button>
  ) : (
    <span className={look}>{content}</span>
  )
}
