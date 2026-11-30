import { useEffect, useRef, useState } from 'react'
import {
  BUILTIN_ACTION_INFO,
  MAX_ACTION_NAME,
  MAX_ACTION_PROMPT,
  MAX_CUSTOM_ACTIONS,
  type ActionStyle,
  type QuickAction
} from '@shared/actions'
import {
  acceleratorFromKeyEvent,
  formatAccelerator,
  parseAccelerator,
  type ShortcutPlatform,
  type ShortcutStatus
} from '@shared/shortcuts'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const incomplete = (a: QuickAction) => a.builtin === null && (!a.name.trim() || !a.prompt.trim())

/** Records a global shortcut (other shortcuts are paused meanwhile). Backspace clears. */
function ShortcutRecorder({
  value,
  platform,
  onChange
}: {
  value: string | null
  platform: ShortcutPlatform
  onChange: (accelerator: string | null) => void
}) {
  const [recording, setRecording] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  // Latest onChange without restarting the recording effect (which pauses all shortcuts).
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  })

  useEffect(() => {
    if (!recording) return
    void bridge().invoke('shortcuts:setRecording', { recording: true })
    const stop = () => setRecording(false)
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const bare = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
      if (bare && event.code === 'Escape') return stop()
      if (bare && (event.code === 'Backspace' || event.code === 'Delete')) {
        onChangeRef.current(null)
        return stop()
      }
      const accelerator = acceleratorFromKeyEvent(event, platform)
      if (!accelerator) return
      const parsed = parseAccelerator(accelerator, platform)
      if (!parsed.ok) return setHint(parsed.error)
      onChangeRef.current(accelerator)
      stop()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', stop)
      setHint(null)
      void bridge().invoke('shortcuts:setRecording', { recording: false })
    }
  }, [recording, platform])

  return (
    <span className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => setRecording(!recording)}
        title={
          recording
            ? (hint ?? 'Press a key combination (Esc cancels, Backspace clears)')
            : undefined
        }
        className={`min-w-24 rounded-md border px-2 py-0.5 text-xs ${
          recording
            ? 'border-sky-400 bg-sky-50 text-sky-800'
            : 'border-neutral-300 text-neutral-700 hover:bg-neutral-100'
        }`}
      >
        {recording ? 'Press keys…' : value ? formatAccelerator(value, platform) : 'Add shortcut'}
      </button>
      {value && !recording && (
        <button
          type="button"
          aria-label="Remove shortcut"
          onClick={() => onChange(null)}
          className="rounded px-1 text-xs text-neutral-400 hover:text-neutral-700"
        >
          ✕
        </button>
      )}
    </span>
  )
}

function StatusNote({ status }: { status: ShortcutStatus | undefined }) {
  if (!status || status.state !== 'failed') return null
  return <p className="mt-1 text-xs text-amber-700">{status.reason}</p>
}

/** Settings > Quick actions: show/hide the built-ins, shortcuts, and custom actions. */
export function QuickActionsSection({
  settings,
  update,
  platform
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
  platform: ShortcutPlatform
}) {
  const saved = settings?.quickActions ?? []
  const savedKey = JSON.stringify(saved)
  const [shownKey, setShownKey] = useState(savedKey)
  const [list, setList] = useState<QuickAction[]>(saved)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<Record<string, ShortcutStatus>>({})

  // Saved list changed (first load, or saved): show it, keeping new actions not saved yet.
  if (savedKey !== shownKey) {
    setShownKey(savedKey)
    setList([...saved, ...list.filter((a) => incomplete(a) && !saved.some((s) => s.id === a.id))])
  }

  useEffect(() => {
    const read = (state: { quickActions?: Record<string, ShortcutStatus> | undefined }) =>
      setStatus(state.quickActions ?? {})
    void bridge()
      .invoke('shortcuts:get')
      .then(read)
      .catch(() => {})
    return bridge().on('shortcuts:changed', read)
  }, [])

  const save = (next: QuickAction[]) => {
    setList(next)
    // Actions still missing a name or prompt stay here until they're filled in.
    void update({ quickActions: next.filter((a) => !incomplete(a)) })
      .then(() => setError(null))
      .catch((e: unknown) => setError(message(e)))
  }
  const edit = (id: string, patch: Partial<QuickAction>) =>
    setList((current) => current.map((a) => (a.id === id ? { ...a, ...patch } : a)))
  const change = (id: string, patch: Partial<QuickAction>) =>
    save(list.map((a) => (a.id === id ? { ...a, ...patch } : a)))

  const customCount = list.filter((a) => a.builtin === null).length
  const add = () =>
    setList([
      ...list,
      {
        id: `custom-${crypto.randomUUID()}`,
        builtin: null,
        name: '',
        prompt: '',
        style: 'speak',
        shortcut: null,
        enabled: true
      }
    ])

  return (
    <section className="max-w-lg rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">Quick actions</h2>
      <p className="mt-1 text-xs text-neutral-500">
        One-click buttons under the answer in the overlay. Each can have a global shortcut.
      </p>

      <ul className="mt-3 divide-y divide-neutral-100">
        {list.map((action) => (
          <li key={action.id} className="py-3 text-sm">
            <div className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={action.enabled}
                onChange={(e) => change(action.id, { enabled: e.target.checked })}
                aria-label={`Show ${action.name || 'this action'}`}
                className="mt-1 h-4 w-4 accent-neutral-900"
              />
              <div className="min-w-0 flex-1">
                {action.builtin ? (
                  <>
                    <span className="font-medium">{action.name}</span>
                    <span className="mt-0.5 block text-xs text-neutral-500">
                      {BUILTIN_ACTION_INFO[action.builtin].hint}
                    </span>
                  </>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={action.name}
                        maxLength={MAX_ACTION_NAME}
                        placeholder="Button name"
                        onChange={(e) => edit(action.id, { name: e.target.value })}
                        onBlur={() => save(list)}
                        className="min-w-0 flex-1 rounded-md border border-neutral-300 px-2 py-1 text-sm"
                      />
                      <select
                        value={action.style}
                        onChange={(e) =>
                          change(action.id, { style: e.target.value as ActionStyle })
                        }
                        className="rounded-md border border-neutral-300 bg-white px-1.5 py-1 text-xs"
                        aria-label="Output"
                      >
                        <option value="speak">Something to say</option>
                        <option value="notes">Notes to read</option>
                      </select>
                    </div>
                    <textarea
                      value={action.prompt}
                      maxLength={MAX_ACTION_PROMPT}
                      rows={2}
                      placeholder="What should it do? e.g. Turn my last answer into a short story with a result."
                      onChange={(e) => edit(action.id, { prompt: e.target.value })}
                      onBlur={() => save(list)}
                      className="w-full rounded-md border border-neutral-300 px-2 py-1 text-xs"
                    />
                    {incomplete(action) && (
                      <span className="text-xs text-neutral-400">
                        Saved once it has a name and a prompt.
                      </span>
                    )}
                  </div>
                )}
                <StatusNote status={status[action.id]} />
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <ShortcutRecorder
                  value={action.shortcut}
                  platform={platform}
                  onChange={(shortcut) => change(action.id, { shortcut })}
                />
                {!action.builtin && (
                  <button
                    type="button"
                    onClick={() => save(list.filter((a) => a.id !== action.id))}
                    className="text-xs text-neutral-400 hover:text-red-600"
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>

      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
      <button
        type="button"
        onClick={add}
        disabled={!settings || customCount >= MAX_CUSTOM_ACTIONS}
        className="mt-2 rounded-md border border-neutral-300 px-3 py-1 text-xs font-medium hover:bg-neutral-100 disabled:opacity-50"
      >
        + Add action
      </button>
    </section>
  )
}
