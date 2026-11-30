/**
 * Pick the resume for a session (wizard): one card per resume as a radio, "No resume", and
 * "+ Upload new" (uploads, analyses and selects it).
 */
import { useEffect, useRef, useState } from 'react'
import { lastUsedLabel } from '@shared/resumes'
import { cx, Spinner } from '@ui'
import { UploadResume } from './UploadResume'
import { useResumes } from './useResumes'

export function ResumePicker({
  value,
  onChange,
  /** Pick the default resume when nothing is selected yet (new sessions). */
  selectDefault = false
}: {
  value: string | null
  onChange: (id: string | null) => void
  selectDefault?: boolean
}) {
  const { resumes } = useResumes()
  const [uploading, setUploading] = useState(false)

  // New session: start with the default resume (once: choosing "No resume" afterwards sticks).
  const applied = useRef(!selectDefault)
  const fallback = resumes?.find((r) => r.isDefault)?.id
  useEffect(() => {
    if (applied.current || !fallback) return
    applied.current = true
    if (value === null) onChange(fallback)
  }, [fallback, onChange, value])

  if (resumes === undefined) return <Spinner size={18} />
  if (resumes === null) {
    return (
      <p className="text-label text-muted">
        Resumes need a MongoDB connection (Settings &gt; API keys).
      </p>
    )
  }

  const option = (id: string | null, title: string, subtitle: string, skills: string[] = []) => {
    const selected = value === id
    return (
      <button
        key={id ?? 'none'}
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={() => onChange(id)}
        className={cx(
          'cp-focus flex items-start gap-3 rounded-card border p-3 text-left transition-colors',
          selected ? 'border-accent bg-accent/10' : 'border-glass-border bg-glass hover:bg-hover'
        )}
      >
        <span
          aria-hidden
          className={cx(
            'mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border-2',
            selected ? 'border-accent' : 'border-subtle'
          )}
        >
          {selected && <span className="h-2 w-2 rounded-full bg-accent" />}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-body font-medium text-fg">{title}</span>
          <span className="block truncate text-label text-muted">{subtitle}</span>
          {skills.length > 0 && (
            <span className="mt-1 block truncate text-caption text-subtle">
              {skills.slice(0, 5).join(' · ')}
            </span>
          )}
        </span>
      </button>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        role="radiogroup"
        aria-label="Resume"
        className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2"
      >
        {resumes.map((r) =>
          option(
            r.id,
            r.label + (r.isDefault ? ' (default)' : ''),
            r.headline || lastUsedLabel(r.lastUsedAt),
            r.skills
          )
        )}
        {option(null, 'No resume', 'Answers without your background')}
        {!uploading && (
          <button
            type="button"
            onClick={() => setUploading(true)}
            className="cp-focus grid place-items-center rounded-card border-2 border-dashed border-glass-border p-3 text-body font-medium text-accent hover:bg-hover"
          >
            + Upload new
          </button>
        )}
      </div>
      {uploading && (
        <UploadResume
          compact
          onDone={(r) => {
            setUploading(false)
            onChange(r.id)
          }}
          onCancel={() => setUploading(false)}
        />
      )}
    </div>
  )
}
