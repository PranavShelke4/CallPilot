import { useEffect } from 'react'
import {
  acceleratorFromKeyEvent,
  formatAccelerator,
  parseAccelerator,
  SHORTCUT_ACTIONS,
  SHORTCUT_LABELS,
  type ShortcutAction,
  type ShortcutPlatform,
  type ShortcutStatus
} from '@shared/shortcuts'
import { useShortcutsStore } from '../stores/shortcuts'

function StatusNote({ status, platform }: { status: ShortcutStatus; platform: ShortcutPlatform }) {
  switch (status.state) {
    case 'registered':
    case 'suspended':
      return null
    case 'disabled':
      return <span className="text-neutral-400">Off</span>
    case 'fallback':
      return (
        <span className="text-amber-600" title={status.reason}>
          Taken by another app, using {formatAccelerator(status.accelerator, platform)}
        </span>
      )
    case 'failed':
      return <span className="text-red-600">Not active: {status.reason}</span>
    case 'conflict':
      return (
        <span className="text-red-600">
          Same as &ldquo;{SHORTCUT_LABELS[status.conflictsWith]}&rdquo;
        </span>
      )
  }
}

/** Captures the next key combination while an action is being recorded. */
function useRecorder(platform: ShortcutPlatform) {
  const recording = useShortcutsStore((s) => s.recording)
  const commit = useShortcutsStore((s) => s.commit)
  const cancel = useShortcutsStore((s) => s.cancelRecording)
  const setError = useShortcutsStore((s) => s.setError)

  useEffect(() => {
    if (!recording) return
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const bare = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
      if (bare && event.code === 'Escape') return void cancel()
      if (bare && (event.code === 'Backspace' || event.code === 'Delete')) return void commit(null)

      const accelerator = acceleratorFromKeyEvent(event, platform)
      if (!accelerator) return // only modifiers held so far
      const parsed = parseAccelerator(accelerator, platform)
      if (!parsed.ok) return setError(parsed.error)
      void commit(accelerator)
    }
    const onBlur = () => void cancel()
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [recording, commit, cancel, setError, platform])
}

export function ShortcutsSection({ platform }: { platform: ShortcutPlatform }) {
  const state = useShortcutsStore((s) => s.state)
  const error = useShortcutsStore((s) => s.error)
  const recording = useShortcutsStore((s) => s.recording)
  const load = useShortcutsStore((s) => s.load)
  const subscribe = useShortcutsStore((s) => s.subscribe)
  const startRecording = useShortcutsStore((s) => s.startRecording)
  const cancelRecording = useShortcutsStore((s) => s.cancelRecording)
  const reset = useShortcutsStore((s) => s.reset)

  useEffect(() => {
    void load()
    return subscribe()
  }, [load, subscribe])

  useRecorder(platform)

  const toggleRecording = (action: ShortcutAction) =>
    void (recording === action ? cancelRecording() : startRecording(action))

  return (
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-neutral-700">Keyboard shortcuts</h2>
        <button
          type="button"
          onClick={() => void reset()}
          disabled={!state || recording !== null}
          className="text-xs text-neutral-500 hover:text-neutral-900 disabled:opacity-50"
        >
          Reset to defaults
        </button>
      </div>
      <p className="mt-1 text-xs text-neutral-500">
        These work system-wide. Click a shortcut, then press the new keys. Esc cancels, Backspace
        turns it off.
      </p>

      {error && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <ul className="mt-3 divide-y divide-neutral-100">
        {SHORTCUT_ACTIONS.map((action) => {
          const binding = state?.bindings[action] ?? null
          const isRecording = recording === action
          return (
            <li key={action} className="flex items-center justify-between gap-4 py-2 text-sm">
              <div className="min-w-0">
                <div>{SHORTCUT_LABELS[action]}</div>
                {state && !isRecording && (
                  <div className="text-xs">
                    <StatusNote status={state.status[action]} platform={platform} />
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={!state}
                onClick={() => toggleRecording(action)}
                aria-label={`Change shortcut for ${SHORTCUT_LABELS[action]}`}
                className={`min-w-28 shrink-0 rounded-md border px-2 py-1 font-mono text-xs ${
                  isRecording
                    ? 'animate-pulse border-emerald-500 bg-emerald-50 text-emerald-700'
                    : 'border-neutral-200 bg-neutral-50 hover:border-neutral-400'
                }`}
              >
                {isRecording
                  ? 'Press keys…'
                  : binding
                    ? formatAccelerator(binding, platform)
                    : 'Off'}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
