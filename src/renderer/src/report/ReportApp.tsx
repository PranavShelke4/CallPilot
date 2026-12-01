/**
 * Session report (opened from Home for an ended session, `?id=`): the AI notes, the answers
 * given and the transcript. A first version; the full report comes with its own spec.
 */
import { useEffect, useState } from 'react'
import { formatDuration } from '@shared/home'
import type { SessionDetail } from '@shared/sessions'
import type { ThemeSetting } from '@shared/tokens'
import { Card, PillButton, Spinner, TextArea, useAppearance } from '@ui'
import { bridge } from '../lib/bridge'
import { AnswerMarkdown } from '../overlay/answer/Markdown'

const id = new URLSearchParams(location.search).get('id') ?? ''

type SavedAnswer = SessionDetail['answers'][number]

/**
 * One answer, editable: rewriting it to what you'd rather say saves it and teaches the voice
 * profile (your edits shape answers in later sessions).
 */
function ReportAnswer({
  answer,
  onSaved
}: {
  answer: SavedAnswer
  onSaved: (text: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = () => {
    const text = draft?.trim() ?? ''
    if (!answer.id || !text) return
    setSaving(true)
    setError(null)
    bridge()
      .invoke('history:editAnswer', { id: answer.id, answer: text })
      .then(() => {
        onSaved(text)
        setDraft(null)
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
      )
      .finally(() => setSaving(false))
  }
  return (
    <li>
      <div className="flex items-baseline gap-2">
        <p className="flex-1 text-label font-medium text-muted">
          {answer.question || 'Suggestion'}
          {answer.edited && <span className="ml-2 text-subtle">· edited</span>}
        </p>
        {answer.id && draft === null && (
          <button
            type="button"
            className="cp-focus rounded text-label text-accent hover:underline"
            onClick={() => setDraft(answer.answer)}
          >
            Edit
          </button>
        )}
      </div>
      {draft === null ? (
        <div className="mt-1 text-body leading-relaxed">
          <AnswerMarkdown text={answer.answer} />
        </div>
      ) : (
        <div className="mt-1 flex flex-col gap-2">
          <TextArea
            label="What you’d rather say (teaches your voice profile)"
            value={draft}
            onChange={setDraft}
            rows={8}
            maxLength={20_000}
          />
          {error && <p className="text-label text-danger">{error}</p>}
          <div className="flex gap-2">
            <PillButton
              label="Save"
              variant="accent"
              loading={saving}
              disabled={!draft.trim() || draft.length > 20_000}
              onClick={save}
            />
            <PillButton label="Cancel" disabled={saving} onClick={() => setDraft(null)} />
          </div>
        </div>
      )}
    </li>
  )
}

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
                <ReportAnswer
                  key={a.id ?? i}
                  answer={a}
                  onSaved={(text) =>
                    setDetail((d) =>
                      d
                        ? {
                            ...d,
                            answers: d.answers.map((x, j) =>
                              j === i ? { ...x, answer: text, edited: true } : x
                            )
                          }
                        : d
                    )
                  }
                />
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
