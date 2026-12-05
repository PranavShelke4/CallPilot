/**
 * After a session: the Markdown export (the report's sections are the session's notes; see
 * src/main/report/prompt.ts). Pure, so it's testable.
 */
import type { SessionDetail } from '@shared/sessions'

function formatOffset(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) return 'not ended'
  const m = Math.round(seconds / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

/** The whole session as Markdown (the report, then the answers, then the transcript). */
export function sessionMarkdown(detail: SessionDetail): string {
  const date = new Date(detail.createdAt)
  const lines = [
    `# ${detail.title}`,
    '',
    `- **Date:** ${date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`,
    `- **Type:** ${detail.mode}`,
    ...(detail.company ? [`- **Company:** ${detail.company}`] : []),
    `- **Duration:** ${formatDuration(detail.durationS)}`,
    ...(detail.documents.length ? [`- **Documents:** ${detail.documents.join(', ')}`] : []),
    '',
    detail.notes?.trim() || '## Report\n\n_No report was made for this session._',
    ''
  ]
  if (detail.answers.length) {
    lines.push('## Suggested answers', '')
    for (const a of detail.answers) {
      lines.push(`### ${a.question || '(no question)'}`, '', a.answer.trim(), '')
    }
  }
  lines.push('## Transcript', '')
  if (detail.segments.length) {
    for (const s of detail.segments) {
      lines.push(
        `**${s.speaker === 'me' ? 'Me' : 'Them'}** (${formatOffset(s.startMs)}): ${s.text}  `
      )
    }
  } else {
    lines.push('_No transcript was saved._')
  }
  return `${lines.join('\n').trim()}\n`
}
