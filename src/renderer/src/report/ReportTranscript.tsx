/** The full transcript (Them / Me) with CallPilot's answer cards where they appeared. */
import { useMemo, useState } from 'react'
import { interleaveAnswers } from '@shared/report'
import type { SessionDetail } from '@shared/sessions'
import { Card, PillButton, TextArea } from '@ui'
import { bridge } from '../lib/bridge'
import { AnswerMarkdown } from '../overlay/answer/Markdown'
import { errorText } from './useReport'

type SavedAnswer = SessionDetail['answers'][number]

function formatOffset(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

/**
 * An answer card: Edit rewrites it (saved, and it teaches the voice profile); Save to answer
 * bank keeps it for next time (a matching question shows it at once).
 */
function AnswerCard({
  answer,
  saved,
  onChange
}: {
  answer: SavedAnswer
  saved: boolean
  onChange: (patch: Partial<SavedAnswer>) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = answer.id
  const canSave = saved && !!id

  const run = (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    work()
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false))
  }
  const saveEdit = () => {
    const text = draft?.trim() ?? ''
    if (!id || !text) return
    run(async () => {
      await bridge().invoke('history:editAnswer', { id, answer: text })
      onChange({ answer: text, edited: true })
      setDraft(null)
    })
  }
  const toggleBank = () => {
    if (!id) return
    run(async () => {
      if (answer.bankId) {
        await bridge().invoke('report:removeFromBank', { answerId: id })
        onChange({ bankId: undefined })
      } else {
        const { bankId } = await bridge().invoke('report:saveToBank', { answerId: id })
        onChange({ bankId })
      }
    })
  }

  return (
    <div className="my-2 ml-6 rounded-card border border-accent/30 bg-accent/5 p-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="flex-1 text-label font-medium text-muted">
          <span className="text-accent">CallPilot</span>
          {answer.question ? ` · ${answer.question}` : ''}
          {answer.edited && <span className="ml-1 text-subtle">· edited</span>}
          {answer.bankId && <span className="ml-1 text-success">· in answer bank</span>}
        </p>
        {canSave && draft === null && (
          <>
            <button
              type="button"
              className="cp-focus rounded text-label text-accent hover:underline"
              onClick={() => setDraft(answer.answer)}
            >
              Edit
            </button>
            {answer.question && (
              <button
                type="button"
                disabled={busy}
                className="cp-focus rounded text-label text-accent hover:underline disabled:opacity-50"
                onClick={toggleBank}
                title={
                  answer.bankId
                    ? 'Remove from the answer bank'
                    : 'Show this answer at once when a similar question comes up again'
                }
              >
                {answer.bankId ? 'Remove from bank' : 'Save to answer bank'}
              </button>
            )}
          </>
        )}
      </div>
      {draft === null ? (
        <div className="mt-1 text-body leading-relaxed">
          <AnswerMarkdown text={answer.answer} />
        </div>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          <TextArea
            label="What you’d rather say (teaches your voice profile)"
            value={draft}
            onChange={setDraft}
            rows={8}
            maxLength={20_000}
          />
          <div className="flex gap-2">
            <PillButton
              label="Save"
              variant="accent"
              loading={busy}
              disabled={!draft.trim() || draft.length > 20_000}
              onClick={saveEdit}
            />
            <PillButton label="Cancel" disabled={busy} onClick={() => setDraft(null)} />
          </div>
        </div>
      )}
      {error && <p className="mt-1 text-label text-danger">{error}</p>}
    </div>
  )
}

export function TranscriptCard({
  detail,
  saved,
  onAnswerChange
}: {
  detail: SessionDetail
  saved: boolean
  onAnswerChange: (index: number, patch: Partial<SavedAnswer>) => void
}) {
  const rows = useMemo(
    () => interleaveAnswers(detail.segments, detail.answers, detail.createdAt),
    [detail.segments, detail.answers, detail.createdAt]
  )
  return (
    <Card
      title="Transcript"
      description={
        detail.answers.length
          ? 'CallPilot’s answers appear where they were shown. Edits teach your voice profile.'
          : undefined
      }
    >
      {rows.length ? (
        <div className="text-body leading-snug">
          {rows.map((row, i) =>
            row.kind === 'line' ? (
              <p key={i} className="flex gap-2 py-0.5">
                <span className="w-10 shrink-0 text-right text-caption text-subtle tabular-nums">
                  {formatOffset(row.startMs)}
                </span>
                <span>
                  <span
                    className={
                      row.speaker === 'them'
                        ? 'font-semibold text-accent'
                        : 'font-semibold text-muted'
                    }
                  >
                    {row.speaker === 'them' ? 'Them' : 'Me'}
                  </span>{' '}
                  {row.text}
                </span>
              </p>
            ) : (
              <AnswerCard
                key={`a${row.index}`}
                answer={detail.answers[row.index]!}
                saved={saved}
                onChange={(patch) => onAnswerChange(row.index, patch)}
              />
            )
          )}
        </div>
      ) : (
        <p className="text-body text-muted">No transcript was saved.</p>
      )}
    </Card>
  )
}
