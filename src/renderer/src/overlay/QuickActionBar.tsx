import { BUILTIN_ACTION_INFO } from '@shared/actions'
import { bridge } from '../lib/bridge'
import { useAnswersStore } from '../stores/answers'
import { FOCUS_ASK_EVENT } from './chatEvents'

/** One-click actions under the answer panel (edit the list in Settings > Quick actions). */
export function QuickActionBar() {
  const actions = useAnswersStore((s) => s.quickActions)
  const shortcuts = useAnswersStore((s) => s.quickShortcuts)
  if (actions.length === 0) return null

  return (
    <div
      className="overlay-scroll -mx-1 flex shrink-0 gap-1 overflow-x-auto px-1 pb-0.5"
      role="toolbar"
      aria-label="Quick actions"
    >
      {actions.map((action) => {
        const hint = action.builtin ? BUILTIN_ACTION_INFO[action.builtin].hint : action.prompt
        const shortcut = shortcuts[action.id]
        return (
          <button
            key={action.id}
            type="button"
            title={shortcut ? `${hint} (${shortcut})` : hint}
            onClick={() => {
              if (action.builtin === 'ask') window.dispatchEvent(new Event(FOCUS_ASK_EVENT))
              else void bridge().invoke('assist:runAction', { id: action.id })
            }}
            className="no-drag shrink-0 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] whitespace-nowrap text-neutral-200 hover:border-white/20 hover:bg-white/10"
          >
            {action.name}
          </button>
        )
      })}
    </div>
  )
}
