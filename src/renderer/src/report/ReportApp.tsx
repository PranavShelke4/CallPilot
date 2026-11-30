/**
 * Session report (opened from Home for an ended session, `?id=`): the AI notes, the answers
 * given and the transcript. A first version; the full report comes with its own spec.
 */
import { useEffect, useState } from 'react'
import { formatDuration } from '@shared/home'
import type { SessionDetail } from '@shared/sessions'
import type { ThemeSetting } from '@shared/tokens'
import { Card, PillButton, Spinner, useAppearance } from '@ui'
import { bridge } from '../lib/bridge'
import { AnswerMarkdown } from '../overlay/answer/Markdown'

const id = new URLSearchParams(location.search).get('id') ?? ''

export function ReportApp() {
  const [theme, setTheme] = useState<ThemeSetting>()
  useAppearance(theme, 14)
  const [detail, setDetail] = useState<SessionDetail | null>(null)
  const [error, setError] = useState<string | null>(id ? null : 'No session selected.')

  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then((s) => setTheme(s.theme))
      .catch(() => setTheme('dark'))
    if (!id) return
    bridge()
      .invoke('history:detail', { id })
      .then(setDetail)
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
      )
  }, [])

  if (error) {
    return (
      <div className="grid h-screen place-items-center bg-canvas text-body text-muted">{error}</div>
    )
  }
  if (!detail) {
    return (
      <div className="grid h-screen place-items-center bg-canvas">
        <Spinner size={24} />
      </div>
    )
  }

  const meta = [
    detail.company,
    detail.role,
    new Date(detail.createdAt).toLocaleString(),
    formatDuration(detail.durationS)
  ].filter(Boolean)

  return (
    <div className="overlay-scroll h-screen overflow-y-auto bg-canvas font-ui text-fg">
      <main className="mx-auto max-w-3xl space-y-4 px-8 py-6">
        <header className="flex items-start gap-4">
          <div className="flex-1">
            <h1 className="text-heading font-semibold">{detail.title}</h1>
            <p className="mt-1 text-label text-muted">{meta.join(' · ')}</p>
          </div>
          <PillButton
            label="Export Markdown"
            onClick={() =>
              void bridge()
                .invoke('history:exportMarkdown', { id })
                .catch(() => {})
            }
          />
        </header>

        <Card title="Notes">
          {detail.notes ? (
            <div className="text-body leading-relaxed">
              <AnswerMarkdown text={detail.notes} />
            </div>
          ) : (
            <p className="text-body text-muted">No notes for this session.</p>
          )}
        </Card>

        <Card title={`Answers (${detail.answers.length})`}>
          {detail.answers.length ? (
            <ol className="space-y-4">
              {detail.answers.map((a, i) => (
                <li key={i}>
                  <p className="text-label font-medium text-muted">{a.question || 'Suggestion'}</p>
                  <div className="mt-1 text-body leading-relaxed">
                    <AnswerMarkdown text={a.answer} />
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-body text-muted">No answers in this session.</p>
          )}
        </Card>

        <Card title="Transcript">
          {detail.segments.length ? (
            <div className="space-y-1.5 text-body leading-snug">
              {detail.segments.map((s, i) => (
                <p key={i}>
                  <span
                    className={
                      s.speaker === 'them'
                        ? 'font-semibold text-accent'
                        : 'font-semibold text-muted'
                    }
                  >
                    {s.speaker === 'them' ? 'Them' : 'Me'}
                  </span>{' '}
                  {s.text}
                </p>
              ))}
            </div>
          ) : (
            <p className="text-body text-muted">No transcript was saved.</p>
          )}
        </Card>
      </main>
    </div>
  )
}
