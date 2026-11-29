import type { OverlayStatus } from '@shared/types'

const STYLES: Record<OverlayStatus, { dot: string; label: string }> = {
  idle: { dot: 'bg-neutral-400', label: 'Idle' },
  listening: { dot: 'bg-emerald-400 animate-pulse', label: 'Listening' },
  thinking: { dot: 'bg-amber-400 animate-pulse', label: 'Thinking' },
  error: { dot: 'bg-red-500', label: 'Error' }
}

export function StatusDot({ status }: { status: OverlayStatus }) {
  const { dot, label } = STYLES[status]
  return (
    <span className="flex items-center gap-1.5" role="status" aria-live="polite">
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      <span className="text-[11px] text-neutral-400">{label}</span>
    </span>
  )
}
