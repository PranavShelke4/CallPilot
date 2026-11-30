/** Tooltip, Toast and SidebarNav. */
import { useId, type ReactNode } from 'react'
import { cx } from './cx'

// --- Tooltip ------------------------------------------------------------------------------

export interface TooltipProps {
  content: ReactNode
  children: ReactNode
  side?: 'top' | 'bottom'
  /** Always visible (the gallery shows it this way). */
  open?: boolean
  className?: string
}

/** Shows on hover and keyboard focus of its child. */
export function Tooltip({ content, children, side = 'top', open, className }: TooltipProps) {
  const id = useId()
  return (
    <span className={cx('group/tip relative inline-flex', className)} aria-describedby={id}>
      {children}
      <span
        id={id}
        role="tooltip"
        className={cx(
          'pointer-events-none absolute left-1/2 z-50 w-max max-w-60 -translate-x-1/2 rounded-control border border-glass-border bg-glass-strong px-2.5 py-1.5 text-caption text-fg shadow-pop backdrop-blur-strong transition-opacity duration-150',
          side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
          open
            ? 'opacity-100'
            : 'opacity-0 group-focus-within/tip:opacity-100 group-hover/tip:opacity-100 group-hover/tip:delay-300'
        )}
      >
        {content}
      </span>
    </span>
  )
}

// --- Toast --------------------------------------------------------------------------------

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

const TONE: Record<ToastTone, string> = {
  info: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger'
}

export interface ToastProps {
  title: ReactNode
  message?: ReactNode
  tone?: ToastTone
  /** Button on the right, e.g. Undo or Retry. */
  action?: { label: string; onClick: () => void }
  onClose?: () => void
  className?: string
}

export function Toast({ title, message, tone = 'info', action, onClose, className }: ToastProps) {
  return (
    <div
      role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}
      className={cx(
        'flex w-80 max-w-full items-start gap-3 rounded-pop border border-glass-border bg-glass-strong p-3 text-fg shadow-pop backdrop-blur-strong',
        'cp-animate [animation:cp-toast-in_180ms_ease-out]',
        className
      )}
    >
      <span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', TONE[tone])} />
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium">{title}</p>
        {message && <p className="mt-0.5 text-label text-muted">{message}</p>}
      </div>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="cp-focus shrink-0 rounded-control px-2 py-1 text-label font-medium text-accent hover:bg-hover"
        >
          {action.label}
        </button>
      )}
      {onClose && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onClose}
          className="cp-focus shrink-0 rounded-control px-1.5 text-muted hover:bg-hover hover:text-fg"
        >
          ×
        </button>
      )}
    </div>
  )
}

// --- SidebarNav ---------------------------------------------------------------------------

export interface SidebarItem<T extends string> {
  id: T
  label: string
  icon?: ReactNode
  /** Count or short text on the right. */
  badge?: ReactNode
  disabled?: boolean
}

export interface SidebarNavProps<T extends string> {
  items: readonly SidebarItem<T>[]
  value: T
  onChange: (id: T) => void
  label?: string
  className?: string
}

export function SidebarNav<T extends string>({
  items,
  value,
  onChange,
  label = 'Sections',
  className
}: SidebarNavProps<T>) {
  return (
    <nav aria-label={label} className={cx('flex w-52 flex-col gap-0.5', className)}>
      {items.map((item) => {
        const current = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            aria-current={current ? 'page' : undefined}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            className={cx(
              'cp-focus flex h-9 items-center gap-2.5 rounded-control px-3 text-left text-body transition-colors disabled:opacity-40',
              current ? 'bg-hover font-medium text-fg' : 'text-muted hover:bg-hover hover:text-fg'
            )}
          >
            {item.icon && (
              <span className="flex h-4 w-4 items-center justify-center">{item.icon}</span>
            )}
            <span className="flex-1 truncate">{item.label}</span>
            {item.badge !== undefined && (
              <span className="rounded-pill bg-keycap px-1.5 text-caption text-keycap-fg">
                {item.badge}
              </span>
            )}
          </button>
        )
      })}
    </nav>
  )
}
