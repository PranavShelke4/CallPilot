import { useState } from 'react'
import { normalizeQuickActions } from '@shared/actions'
import {
  ANSWER_FORMAT_LABELS,
  ANSWER_FORMATS,
  ANSWER_LENGTHS,
  ANSWER_TONES,
  SESSION_MODE_LABELS,
  SESSION_MODES,
  type AnswerFormat,
  type AnswerLength,
  type AnswerTone,
  type SessionMode
} from '@shared/answers'
import {
  allPlaybooks,
  duplicatePlaybook,
  isPreset,
  MAX_PLAYBOOK_INSTRUCTIONS,
  MAX_PLAYBOOK_NAME,
  MAX_PLAYBOOKS,
  uniqueName,
  type Playbook
} from '@shared/playbooks'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const LENGTH_LABELS: Record<AnswerLength, string> = {
  short: 'Short',
  medium: 'Medium',
  long: 'Expert'
}

const field = 'rounded-md border border-glass-border bg-surface px-2 py-1 text-xs'
const button =
  'rounded-md border border-glass-border px-2.5 py-1 text-xs font-medium hover:bg-hover disabled:opacity-50'

/** Editing one of the user's playbooks (presets are duplicated first). */
function PlaybookEditor({
  playbook,
  actions,
  onSave,
  onCancel
}: {
  playbook: Playbook
  actions: { id: string; name: string }[]
  onSave: (next: Playbook) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(playbook)
  const set = (patch: Partial<Playbook>) => setDraft((d) => ({ ...d, ...patch }))
  const style = (patch: Partial<Playbook['answerStyle']>) =>
    setDraft((d) => ({ ...d, answerStyle: { ...d.answerStyle, ...patch } }))
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-md border border-glass-border p-3">
      <label className="flex flex-col gap-1 text-xs text-muted">
        Name
        <input
          type="text"
          value={draft.name}
          maxLength={MAX_PLAYBOOK_NAME}
          onChange={(e) => set({ name: e.target.value })}
          className={`${field} text-sm text-fg`}
        />
      </label>
      <div className="flex flex-wrap gap-2 text-xs text-muted">
        <label className="flex flex-col gap-1">
          Session type
          <select
            value={draft.mode}
            onChange={(e) => set({ mode: e.target.value as SessionMode })}
            className={field}
          >
            {SESSION_MODES.map((m) => (
              <option key={m} value={m}>
                {SESSION_MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Format
          <select
            value={draft.answerStyle.format}
            onChange={(e) => style({ format: e.target.value as AnswerFormat })}
            className={field}
          >
            {ANSWER_FORMATS.map((f) => (
              <option key={f} value={f}>
                {ANSWER_FORMAT_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Depth
          <select
            value={draft.answerStyle.length}
            onChange={(e) => style({ length: e.target.value as AnswerLength })}
            className={field}
          >
            {ANSWER_LENGTHS.map((l) => (
              <option key={l} value={l}>
                {LENGTH_LABELS[l]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Tone
          <select
            value={draft.answerStyle.tone}
            onChange={(e) => style({ tone: e.target.value as AnswerTone })}
            className={field}
          >
            {ANSWER_TONES.map((t) => (
              <option key={t} value={t}>
                {t[0]!.toUpperCase() + t.slice(1)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1 text-xs text-muted">
        Instructions (added to every answer while it’s in use)
        <textarea
          value={draft.instructions}
          maxLength={MAX_PLAYBOOK_INSTRUCTIONS}
          rows={4}
          onChange={(e) => set({ instructions: e.target.value })}
          className={`${field} text-fg`}
        />
      </label>
      <fieldset className="text-xs text-muted">
        <legend className="mb-1">Quick actions in the bar</legend>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {actions.map((a) => (
            <label key={a.id} className="flex items-center gap-1.5 text-fg">
              <input
                type="checkbox"
                checked={draft.quickActions.includes(a.id)}
                onChange={(e) =>
                  set({
                    quickActions: e.target.checked
                      ? [...draft.quickActions, a.id]
                      : draft.quickActions.filter((id) => id !== a.id)
                  })
                }
                className="h-3.5 w-3.5 accent-[var(--cp-accent)]"
              />
              {a.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={!draft.name.trim()}
          onClick={() => onSave({ ...draft, name: draft.name.trim() })}
          className={`${button} bg-accent/15`}
        >
          Save
        </button>
        <button type="button" onClick={onCancel} className={button}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/**
 * Settings › Playbooks: the presets and the user's playbooks. Use one (sets the session type,
 * answer style and quick-action bar, and adds its instructions to answers), duplicate, edit,
 * delete, and export / import as JSON.
 */
export function PlaybooksSection({
  settings,
  update
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const saved = settings?.playbooks ?? []
  const list = allPlaybooks(saved)
  const active = settings?.activePlaybookId ?? null
  const actions = normalizeQuickActions(settings?.quickActions).map((a) => ({
    id: a.id,
    name: a.name
  }))
  const full = saved.length >= MAX_PLAYBOOKS

  const run = (work: Promise<unknown>, done?: string) => {
    setError(null)
    setNote(null)
    work.then(() => done && setNote(done)).catch((e: unknown) => setError(message(e)))
  }
  const saveList = (next: Playbook[], extra: AppSettingsPatch = {}) =>
    run(update({ playbooks: next, ...extra }))

  const duplicate = (p: Playbook) => {
    const copy = duplicatePlaybook(p, list, crypto.randomUUID())
    saveList([...saved, copy])
    setEditing(copy.id)
  }
  const create = () => {
    const blank: Playbook = {
      id: crypto.randomUUID(),
      name: uniqueName('New playbook', list),
      mode: settings?.sessionMode ?? 'general',
      instructions: '',
      quickActions: actions.filter((a) => a.id === 'say' || a.id === 'ask').map((a) => a.id),
      answerStyle: {
        format: settings?.answerFormat ?? 'bullets',
        length: settings?.answerLength ?? 'medium',
        tone: settings?.answerTone ?? 'professional'
      }
    }
    saveList([...saved, blank])
    setEditing(blank.id)
  }

  return (
    <section className="rounded-card border border-glass-border bg-surface p-5">
      <h2 className="text-sm font-semibold text-fg">Playbooks</h2>
      <p className="mt-1 text-xs text-muted">
        A playbook sets the session type, the answer style and the quick-action bar, and adds its
        instructions to every answer. Presets can be duplicated and then edited.
      </p>

      <ul className="mt-3 divide-y divide-glass-border">
        {list.map((p) => {
          const preset = isPreset(p.id)
          return (
            <li key={p.id} className="py-3 text-sm">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{p.name}</span>
                  {preset && <span className="ml-2 text-xs text-subtle">Preset</span>}
                  {active === p.id && (
                    <span className="ml-2 rounded-full bg-accent/15 px-2 py-0.5 text-xs text-accent">
                      In use
                    </span>
                  )}
                  <span className="mt-0.5 block text-xs text-muted">
                    {SESSION_MODE_LABELS[p.mode]} · {ANSWER_FORMAT_LABELS[p.answerStyle.format]} ·{' '}
                    {LENGTH_LABELS[p.answerStyle.length]} · {p.answerStyle.tone}
                  </span>
                </div>
                <div className="flex flex-wrap justify-end gap-1.5">
                  {active === p.id ? (
                    <button
                      type="button"
                      onClick={() => run(bridge().invoke('playbooks:use', { id: null }))}
                      className={button}
                    >
                      Stop using
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        run(bridge().invoke('playbooks:use', { id: p.id }), `Using “${p.name}”.`)
                      }
                      className={`${button} bg-accent/15`}
                    >
                      Use
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={full}
                    onClick={() => duplicate(p)}
                    className={button}
                  >
                    Duplicate
                  </button>
                  {!preset && (
                    <button type="button" onClick={() => setEditing(p.id)} className={button}>
                      Edit
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      run(
                        bridge()
                          .invoke('playbooks:export', { id: p.id })
                          .then((r) => {
                            if (r.saved) setNote(`Exported “${p.name}”.`)
                          })
                      )
                    }
                    className={button}
                  >
                    Export
                  </button>
                  {!preset && (
                    <button
                      type="button"
                      onClick={() =>
                        saveList(
                          saved.filter((x) => x.id !== p.id),
                          active === p.id ? { activePlaybookId: null } : {}
                        )
                      }
                      className="px-1 text-xs text-subtle hover:text-danger"
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
              {editing === p.id && !preset && (
                <PlaybookEditor
                  playbook={p}
                  actions={actions}
                  onCancel={() => setEditing(null)}
                  onSave={(next) => {
                    setEditing(null)
                    // Edited while in use: apply the new version once it's saved.
                    run(
                      update({ playbooks: saved.map((x) => (x.id === next.id ? next : x)) }).then(
                        () =>
                          active === next.id
                            ? bridge().invoke('playbooks:use', { id: next.id })
                            : undefined
                      )
                    )
                  }}
                />
              )}
            </li>
          )
        })}
      </ul>

      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      {note && <p className="mt-2 text-xs text-muted">{note}</p>}
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={!settings || full} onClick={create} className={button}>
          + New playbook
        </button>
        <button
          type="button"
          disabled={!settings || full}
          onClick={() =>
            run(
              bridge()
                .invoke('playbooks:import')
                .then((p) => {
                  if (p) setNote(`Imported “${p.name}”.`)
                })
            )
          }
          className={button}
        >
          Import JSON…
        </button>
      </div>
    </section>
  )
}
