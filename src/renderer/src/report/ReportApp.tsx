/**
 * The Session Report (opens on End, or from Home for a past session; `?id=`): summary, key
 * questions and my answers, action items, the email draft, the debrief, and the transcript with
 * answer cards inline (edit, save to the answer bank). Export, copy, delete; HubSpot for sales.
 */
import { useEffect, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { formatDuration } from '@shared/home'
import { canSyncHubSpot } from '@shared/report'
import type { ThemeSetting } from '@shared/tokens'
import { Card, DangerButton, PillButton, Spinner, useAppearance } from '@ui'
import { bridge } from '../lib/bridge'
import { AnswerMarkdown } from '../overlay/answer/Markdown'
import { HubSpotCard } from './HubSpotCard'
import { ActionsCard, DebriefCard, EmailCard, QuestionsCard, SummaryCard } from './ReportSections'
import { TranscriptCard } from './ReportTranscript'
import { errorText, useReport } from './useReport'

const id = new URLSearchParams(location.search).get('id') ?? ''
const plugins = [remarkGfm]

/** Export, copy and delete. */
function ReportActions({ title, saved }: { title: string; saved: boolean }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)

  const act = (label: string, work: () => Promise<string | null>) => {
    setBusy(label)
    setNote(null)
    work()
      .then(setNote)
      .catch((e: unknown) => setNote(errorText(e)))
      .finally(() => setBusy(null))
  }

  if (confirm) {
    return (
      <div className="flex items-center gap-2 text-label" role="alertdialog" aria-label="Delete">
        <span>Delete the transcript, answers, report, documents and screenshots?</span>
        <DangerButton
          label="Delete"
          onClick={() =>
            act('Deleting', async () => {
              await bridge().invoke('history:delete', { id })
              window.close()
              return null
            })
          }
        />
        <PillButton label="Cancel" onClick={() => setConfirm(false)} />
      </div>
    )
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-2">
        <PillButton
          label="Copy"
          disabled={!saved || !!busy}
          onClick={() =>
            act('Copying', async () => {
              const text = await bridge().invoke('history:markdown', { id })
              await bridge().invoke('clipboard:writeText', { text })
              return 'Copied as Markdown'
            })
          }
        />
        <PillButton
          label="Markdown"
          disabled={!saved || !!busy}
          onClick={() =>
            act('Saving', async () =>
              (await bridge().invoke('history:exportMarkdown', { id })).saved
                ? 'Saved Markdown file'
                : null
            )
          }
        />
        <PillButton
          label="PDF"
          disabled={!saved || !!busy}
          onClick={() =>
            act('Saving', async () => {
              const markdown = await bridge().invoke('history:markdown', { id })
              const html = renderToStaticMarkup(
                <Markdown remarkPlugins={plugins}>{markdown}</Markdown>
              )
              return (await bridge().invoke('history:exportPdf', { id, html })).saved
                ? 'Saved PDF'
                : null
            })
          }
        />
        <DangerButton
          label="Delete"
          subtle
          disabled={!saved || !!busy}
          onClick={() => setConfirm(true)}
        />
      </div>
      <p className="text-caption text-muted" aria-live="polite">
        {busy ? `${busy}…` : (note ?? (saved ? '' : `${title} isn’t saved (no database).`))}
      </p>
    </div>
  )
}

export function ReportApp() {
  const [theme, setTheme] = useState<ThemeSetting>()
  useAppearance(theme, 14)
  const { bundle, setBundle, error } = useReport(id)
  const [genError, setGenError] = useState<string | null>(null)

  useEffect(() => {
    void bridge()
      .invoke('settings:get')
      .then((s) => setTheme(s.theme))
      .catch(() => setTheme('dark'))
  }, [])

  if (error) {
    return (
      <div className="grid h-screen place-items-center bg-canvas text-body text-muted">{error}</div>
    )
  }
  if (!bundle) {
    return (
      <div className="grid h-screen place-items-center bg-canvas">
        <Spinner size={24} />
      </div>
    )
  }

  const { detail, report, status, saved } = bundle
  const generate = () => {
    setGenError(null)
    bridge()
      .invoke('report:generate', { id })
      .catch((e: unknown) => setGenError(errorText(e)))
  }
  const meta = [
    detail.company,
    new Date(detail.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }),
    formatDuration(detail.durationS)
  ].filter(Boolean)

  return (
    <div className="overlay-scroll h-screen overflow-y-auto bg-canvas font-ui text-fg">
      <main className="mx-auto max-w-3xl space-y-4 px-8 py-6">
        <header className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-label font-medium text-accent">Session report</p>
            <h1 className="text-heading font-semibold">{detail.title}</h1>
            <p className="mt-1 text-label text-muted">{meta.join(' · ')}</p>
          </div>
          <ReportActions title={detail.title} saved={saved} />
        </header>

        {status === 'generating' && (
          <Card>
            <p className="flex items-center gap-2 text-body text-muted">
              <Spinner size={16} />
              {report ? 'Making the report again…' : 'Writing the report and the debrief…'}
            </p>
          </Card>
        )}

        {!report && status !== 'generating' && (
          <Card title="Report">
            {status === 'error' && (
              <p className="mb-2 text-body text-danger">{bundle.error ?? 'The report failed.'}</p>
            )}
            {detail.notes && (
              <div className="mb-3 text-body leading-relaxed">
                <AnswerMarkdown text={detail.notes} />
              </div>
            )}
            <div className="flex items-center gap-3">
              <PillButton
                label={status === 'error' ? 'Try again' : 'Make the report'}
                variant="accent"
                disabled={!detail.segments.length && !detail.answers.length}
                onClick={generate}
              />
              <span className="text-label text-muted">
                Summary, action items, an email draft and a debrief of your answers.
              </span>
            </div>
            {genError && <p className="mt-2 text-label text-danger">{genError}</p>}
          </Card>
        )}

        {report && (
          <>
            <SummaryCard report={report} />
            <QuestionsCard report={report} />
            <ActionsCard report={report} mode={detail.mode} />
            <EmailCard report={report} mode={detail.mode} />
            <DebriefCard report={report} />
            {status === 'error' && bundle.error && (
              <p className="text-label text-danger">Remaking the report failed: {bundle.error}</p>
            )}
          </>
        )}

        {canSyncHubSpot(detail.mode) && saved && (
          <HubSpotCard sessionId={id} synced={bundle.hubspot} ready={!!report} />
        )}

        <TranscriptCard
          detail={detail}
          saved={saved}
          onAnswerChange={(index, patch) =>
            setBundle((b) =>
              b
                ? {
                    ...b,
                    detail: {
                      ...b.detail,
                      answers: b.detail.answers.map((a, j) =>
                        j === index ? { ...a, ...patch } : a
                      )
                    }
                  }
                : b
            )
          }
        />

        {report && (
          <p className="pb-4 text-center text-caption text-subtle">
            Made by AI ({report.model}) on {new Date(report.generatedAt).toLocaleString()}. Check it
            before you send anything.{' '}
            {status !== 'generating' && (
              <button
                type="button"
                className="cp-focus text-accent hover:underline"
                onClick={generate}
              >
                Make it again
              </button>
            )}
          </p>
        )}
      </main>
    </div>
  )
}
