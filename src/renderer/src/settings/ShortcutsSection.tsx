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
      return <span className="text-subtle">Off</span>
    case 'fallback':
      return (
        <span className="text-warning" title={status.reason}>
          Taken by another app, using {formatAccelerator(status.accelerator, platform)}
        </span>
      )
    case 'failed':
      return <span className="text-danger">Not active: {status.reason}</span>
    case 'conflict':
      return (
        <span className="text-danger">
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
    <section className="rounded-card border border-glass-border bg-surface p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-fg">Keyboard shortcuts</h2>
        <button
          type="button"
          onClick={() => void reset()}
          disabled={!state || recording !== null}
          className="text-xs text-muted hover:text-fg disabled:opacity-50"
        >
          Reset to defaults
        </button>
      </div>
      <p className="mt-1 text-xs text-muted">
        These work system-wide. Click a shortcut, then press the new keys. Esc cancels, Backspace
        turns it off.
      </p>

      {error && (
        <p role="alert" className="mt-3 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      <ul className="mt-3 divide-y divide-glass-border">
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
                    ? 'animate-pulse border-success bg-success/10 text-success'
                    : 'border-glass-border bg-glass hover:border-subtle'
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
