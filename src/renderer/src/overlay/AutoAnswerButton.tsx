import { useAnswersStore } from '../stores/answers'

/** Header toggle for Auto Answer (same setting as Settings > Answers). */
export function AutoAnswerButton() {
  const on = useAnswersStore((s) => s.autoAnswer)
  const setAutoAnswer = useAnswersStore((s) => s.setAutoAnswer)
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => setAutoAnswer(!on)}
      title={
        on
          ? 'Auto Answer on: detected questions are answered automatically'
          : 'Auto Answer off: detected questions show as "Answer this"'
      }
      className={`no-drag flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
        on
          ? 'bg-emerald-400/20 text-emerald-200 hover:bg-emerald-400/30'
          : 'text-neutral-400 hover:bg-white/10 hover:text-neutral-100'
      }`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${on ? 'bg-emerald-400' : 'bg-neutral-500'}`}
        aria-hidden
      />
      Auto
    </button>
  )
}
