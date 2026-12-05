/** The Session Report's AI sections: summary, questions, action items, email and debrief. */
import { useEffect, useRef, useState } from 'react'
import type { SessionMode } from '@shared/answers'
import {
  actionItemText,
  answerScore,
  emailLabel,
  emailText,
  SCORE_KEYS,
  SCORE_LABELS,
  type SessionReport
} from '@shared/report'
import { Card, cx } from '@ui'
import { bridge } from '../lib/bridge'

/** Copies via main (renderers have no clipboard permission) and confirms briefly. */
export function CopyLink({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button
      type="button"
      disabled={!text}
      className="cp-focus rounded px-1.5 text-label text-accent hover:underline disabled:opacity-40"
      onClick={() =>
        void bridge()
          .invoke('clipboard:writeText', { text })
          .then(() => {
            setCopied(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setCopied(false), 1500)
          })
      }
    >
      {copied ? 'Copied' : label}
    </button>
  )
}

const scoreTone = (n: number) =>
  n >= 4
    ? 'bg-success/15 text-success'
    : n >= 3
      ? 'bg-warning/15 text-warning'
      : 'bg-danger/15 text-danger'

function ScorePill({ label, value }: { label: string; value: number }) {
  return (
    <span
      className={cx('rounded-pill px-2 py-0.5 text-caption font-medium', scoreTone(value))}
      title={`${label}: ${value} of 5`}
    >
      {label} {value}/5
    </span>
  )
}

export function SummaryCard({ report }: { report: SessionReport }) {
  return (
    <Card
      title="Summary"
      actions={<CopyLink text={report.summary.map((s) => `- ${s}`).join('\n')} />}
    >
      {report.summary.length ? (
        <ul className="list-disc space-y-1 pl-5 text-body leading-relaxed">
          {report.summary.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      ) : (
        <p className="text-body text-muted">Nothing to summarise.</p>
      )}
    </Card>
  )
}

/** Key questions, each with the gist of what I said. */
export function QuestionsCard({ report }: { report: SessionReport }) {
  const answers = report.debrief.answers
  const copy = answers.length
    ? answers.map((a) => `- ${a.question}\n  Me: ${a.myAnswer}`).join('\n')
    : report.keyQuestions.map((q) => `- ${q}`).join('\n')
  return (
    <Card title="Key questions and my answers" actions={<CopyLink text={copy} />}>
      {answers.length ? (
        <ol className="list-decimal space-y-2 pl-5 text-body">
          {answers.map((a, i) => (
            <li key={i}>
              <p className="font-medium">{a.question}</p>
              <p className="text-muted">{a.myAnswer}</p>
            </li>
          ))}
        </ol>
      ) : report.keyQuestions.length ? (
        <ol className="list-decimal space-y-1 pl-5 text-body">
          {report.keyQuestions.map((q, i) => (
            <li key={i}>{q}</li>
          ))}
        </ol>
      ) : (
        <p className="text-body text-muted">No questions were asked.</p>
      )}
    </Card>
  )
}

export function ActionsCard({ report, mode }: { report: SessionReport; mode: SessionMode }) {
  const items = report.actionItems
  return (
    <Card
      title="Action items and next steps"
      actions={<CopyLink text={items.map((a) => `- [ ] ${actionItemText(a)}`).join('\n')} />}
    >
      {mode === 'sales' && report.nextStep && (
        <p className="mb-3 rounded-control bg-accent/10 px-3 py-2 text-body">
          <span className="font-semibold">Proposed next step: </span>
          {report.nextStep}
        </p>
      )}
      {items.length ? (
        <table className="w-full text-left text-body">
          <thead className="text-label text-muted">
            <tr>
              <th className="pb-1 font-medium">Task</th>
              <th className="pb-1 font-medium">Owner</th>
              <th className="pb-1 font-medium">Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-glass-border">
            {items.map((a, i) => (
              <tr key={i} className="align-top">
                <td className="py-1.5 pr-3">{a.task}</td>
                <td className="py-1.5 pr-3 whitespace-nowrap">{a.owner || '—'}</td>
                <td className="py-1.5 whitespace-nowrap" title={a.dueText || undefined}>
                  {a.due
                    ? new Date(`${a.due}T12:00:00`).toLocaleDateString([], {
                        weekday: 'short',
                        day: 'numeric',
                        month: 'short'
                      })
                    : a.dueText || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-body text-muted">None mentioned.</p>
      )}
    </Card>
  )
}

/** The email draft: editable here, then copied. */
export function EmailCard({ report, mode }: { report: SessionReport; mode: SessionMode }) {
  const [text, setText] = useState(() => emailText(report.email))
  // A remade report brings a new draft.
  const [source, setSource] = useState(report.generatedAt)
  if (source !== report.generatedAt) {
    setSource(report.generatedAt)
    setText(emailText(report.email))
  }
  if (!report.email.body) return null
  return (
    <Card
      title={`${emailLabel(mode)} draft`}
      description="Edit it here, then copy it into your email."
      actions={<CopyLink text={text} />}
    >
      <textarea
        aria-label={`${emailLabel(mode)} draft`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={Math.min(18, Math.max(8, text.split('\n').length + 1))}
        className="cp-focus w-full resize-y rounded-control border border-glass-border bg-glass-strong px-3 py-2 font-ui text-body leading-relaxed text-fg"
      />
    </Card>
  )
}

export function DebriefCard({ report }: { report: SessionReport }) {
  const { answers, readiness, practise } = report.debrief
  if (!answers.length) return null
  const tone = readiness >= 75 ? 'text-success' : readiness >= 50 ? 'text-warning' : 'text-danger'
  return (
    <Card title="Debrief" description="How your answers came across, scored 1–5 by AI.">
      <div className="flex flex-wrap items-start gap-6">
        <div className="text-center">
          <p className={cx('text-[40px] leading-none font-semibold', tone)}>{readiness}</p>
          <p className="mt-1 text-label text-muted">Readiness / 100</p>
        </div>
        {practise.length > 0 && (
          <div className="min-w-0 flex-1">
            <p className="text-label font-medium text-muted">Top things to practise</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5 text-body">
              {practise.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ol>
          </div>
        )}
      </div>
      <ol className="mt-4 space-y-3">
        {answers.map((a, i) => (
          <li key={i} className="rounded-control border border-glass-border p-3">
            <div className="flex items-baseline gap-2">
              <p className="flex-1 text-body font-medium">{a.question}</p>
              <span className="text-label text-muted" title="Average of the four scores">
                {answerScore(a)}/5
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SCORE_KEYS.map((k) => (
                <ScorePill key={k} label={SCORE_LABELS[k]} value={a[k]} />
              ))}
            </div>
            {a.tip && (
              <p className="mt-2 text-body">
                <span className="font-medium text-accent">Tip: </span>
                {a.tip}
              </p>
            )}
          </li>
        ))}
      </ol>
    </Card>
  )
}
