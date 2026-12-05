/**
 * The meeting prompt (bottom right, on top, kept out of screen shares): "Meeting detected:
 * start CallPilot?" with a ready session preselected, or "Meeting ended: end the session?".
 */
import { useEffect, useState } from 'react'
import { MEETING_APP_LABELS, type MeetingPrompt } from '@shared/meetings'
import type { ThemeSetting } from '@shared/tokens'
import { PillButton, Select, useAppearance } from '@ui'
import { bridge } from '../lib/bridge'

/** '' in the select: start without a planned session. */
const NO_SESSION = ''

export function MeetingPromptApp() {
  const [theme, setTheme] = useState<ThemeSetting>()
  useAppearance(theme, 14)
  const [prompt, setPrompt] = useState<MeetingPrompt | null>(null)
  const [choice, setChoice] = useState<{ for: MeetingPrompt; id: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then((s) => setTheme(s.theme))
      .catch(() => setTheme('dark'))
    void bridge()
      .invoke('meeting:prompt')
      .then(setPrompt)
      .catch(() => {})
    return bridge().on('meeting:promptChanged', setPrompt)
  }, [])

  if (!prompt) return null
  const respond = (action: 'start' | 'dismiss' | 'end' | 'keep', sessionId?: string) => {
    setBusy(true)
    void bridge()
      .invoke('meeting:respond', { action, ...(sessionId ? { sessionId } : {}) })
      .catch(() => {})
      .finally(() => setBusy(false))
  }
  const app = MEETING_APP_LABELS[prompt.app]

  return (
    <div className="h-screen p-2 font-ui text-fg">
      <div
        role="dialog"
        aria-label={prompt.kind === 'start' ? 'Meeting detected' : 'Meeting ended'}
        className="drag-region flex h-full flex-col gap-2.5 rounded-card border border-glass-border bg-surface p-3.5 shadow-lg"
      >
        <div className="flex items-start gap-2">
          <span
            aria-hidden
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${prompt.kind === 'start' ? 'bg-success' : 'bg-muted'}`}
          />
          <div className="min-w-0 flex-1">
            <p className="text-body font-semibold">
              {prompt.kind === 'start'
                ? `Meeting detected: start CallPilot?`
                : 'Meeting ended: end the session?'}
            </p>
            <p className="text-caption text-muted">
              {prompt.kind === 'start'
                ? `${app} looks like it's in a meeting.`
                : `${app} closed. End the session and open its report?`}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            className="no-drag cp-focus rounded px-1 text-muted hover:bg-hover hover:text-fg"
            onClick={() => respond(prompt.kind === 'start' ? 'dismiss' : 'keep')}
          >
            ×
          </button>
        </div>

        {prompt.kind === 'start' ? (
          (() => {
            const selected = choice?.for === prompt ? choice.id : (prompt.selectedId ?? NO_SESSION)
            return (
              <>
                <Select
                  className="no-drag"
                  label="Session"
                  value={selected}
                  onChange={(id) => setChoice({ for: prompt, id })}
                  options={[
                    ...prompt.sessions.map((s) => ({ value: s.id, label: s.label })),
                    { value: NO_SESSION, label: 'No planned session' }
                  ]}
                />
                <div className="no-drag mt-auto flex justify-end gap-2">
                  <PillButton label="Not now" disabled={busy} onClick={() => respond('dismiss')} />
                  <PillButton
                    variant="accent"
                    label="Start"
                    loading={busy}
                    onClick={() => respond('start', selected || undefined)}
                  />
                </div>
              </>
            )
          })()
        ) : (
          <div className="no-drag mt-auto flex justify-end gap-2">
            <PillButton label="Keep going" disabled={busy} onClick={() => respond('keep')} />
            <PillButton
              variant="accent"
              label="End and open report"
              loading={busy}
              onClick={() => respond('end')}
            />
          </div>
        )}
      </div>
    </div>
  )
}
