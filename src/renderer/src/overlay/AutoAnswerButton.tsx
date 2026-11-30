import { useAnswersStore } from '../stores/answers'

function HeaderToggle({
  label,
  on,
  onToggle,
  titleOn,
  titleOff,
  color
}: {
  label: string
  on: boolean
  onToggle: () => void
  titleOn: string
  titleOff: string
  color: 'emerald' | 'violet'
}) {
  const active =
    color === 'emerald'
      ? 'bg-emerald-400/20 text-emerald-200 hover:bg-emerald-400/30'
      : 'bg-violet-400/20 text-violet-200 hover:bg-violet-400/30'
  const dot = color === 'emerald' ? 'bg-emerald-400' : 'bg-violet-400'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      title={on ? titleOn : titleOff}
      className={`no-drag flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
        on ? active : 'text-neutral-400 hover:bg-white/10 hover:text-neutral-100'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${on ? dot : 'bg-neutral-500'}`} aria-hidden />
      {label}
    </button>
  )
}

/** Header toggle for Auto Answer (same setting as Settings > Answers). */
export function AutoAnswerButton() {
  const on = useAnswersStore((s) => s.autoAnswer)
  const setAutoAnswer = useAnswersStore((s) => s.setAutoAnswer)
  return (
    <HeaderToggle
      label="Auto"
      on={on}
      onToggle={() => setAutoAnswer(!on)}
      titleOn="Auto Answer on: detected questions are answered automatically"
      titleOff='Auto Answer off: detected questions show as "Answer this"'
      color="emerald"
    />
  )
}

/** Header toggle for Coding mode. */
export function CodingModeButton() {
  const on = useAnswersStore((s) => s.codingMode)
  const setCodingMode = useAnswersStore((s) => s.setCodingMode)
  return (
    <HeaderToggle
      label="Code"
      on={on}
      onToggle={() => setCodingMode(!on)}
      titleOn="Coding mode on: coding and system design questions get code, complexity and a diagram"
      titleOff="Coding mode off"
      color="violet"
    />
  )
}
