/** A resume card: name, headline, skill chips, last used, and its actions. */
import { useState } from 'react'
import { lastUsedLabel, type Resume } from '@shared/resumes'
import { Chip, cx } from '@ui'
import { bridge } from '../lib/bridge'
import { errorText } from './useResumes'

const MAX_CHIPS = 6

function Action({
  label,
  onClick,
  danger,
  disabled
}: {
  label: string
  onClick: () => void
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cx(
        'cp-focus rounded-control px-2 py-1 text-label font-medium hover:bg-hover disabled:opacity-40 disabled:hover:bg-transparent',
        danger ? 'text-danger' : 'text-muted hover:text-fg'
      )}
    >
      {label}
    </button>
  )
}

export function ResumeCard({ resume, onPreview }: { resume: Resume; onPreview: () => void }) {
  const [renaming, setRenaming] = useState(false)
  const [label, setLabel] = useState(resume.label)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = (p: Promise<unknown>) => p.catch((e: unknown) => setError(errorText(e)))

  const saveName = () => {
    setRenaming(false)
    if (label.trim() && label !== resume.label) {
      void run(bridge().invoke('resumes:update', { id: resume.id, patch: { label } }))
    } else setLabel(resume.label)
  }

  const extra = resume.skills.length - MAX_CHIPS

  return (
    <article className="flex flex-col gap-3 rounded-card border border-glass-border bg-glass p-4">
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {renaming ? (
            <input
              autoFocus
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveName()
                if (e.key === 'Escape') {
                  setLabel(resume.label)
                  setRenaming(false)
                }
              }}
              aria-label="Resume name"
              className="cp-focus h-8 w-full rounded-control border border-accent bg-glass-strong px-2 text-body font-semibold text-fg"
            />
          ) : (
            <h3 className="truncate text-body font-semibold text-fg" title={resume.label}>
              {resume.label}
            </h3>
          )}
          <p className="mt-0.5 line-clamp-2 text-label text-muted">
            {resume.headline || (resume.analysisError ? 'Not analysed yet' : 'No headline')}
          </p>
        </div>
        {resume.isDefault && (
          <span className="shrink-0 rounded-pill bg-accent/20 px-2 py-0.5 text-caption font-semibold text-accent">
            Default
          </span>
        )}
      </header>

      <div className="flex min-h-6 flex-wrap gap-1">
        {resume.skills.slice(0, MAX_CHIPS).map((s) => (
          <Chip key={s} variant="jargon">
            {s}
          </Chip>
        ))}
        {extra > 0 && <Chip>+{extra}</Chip>}
      </div>

      <p className="text-caption text-subtle">{lastUsedLabel(resume.lastUsedAt)}</p>

      {error && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}

      <footer className="-mx-2 flex flex-wrap items-center gap-0.5 border-t border-glass-border pt-2">
        <Action label="Preview" onClick={onPreview} />
        <Action label="Rename" onClick={() => setRenaming(true)} />
        <Action
          label="Duplicate"
          onClick={() => void run(bridge().invoke('resumes:duplicate', { id: resume.id }))}
        />
        <Action
          label="Set default"
          disabled={resume.isDefault}
          onClick={() => void run(bridge().invoke('resumes:setDefault', { id: resume.id }))}
        />
        {confirmDelete ? (
          <span className="ml-auto flex items-center gap-1 text-label">
            Delete?
            <Action
              label="Yes"
              danger
              onClick={() => void run(bridge().invoke('resumes:delete', { id: resume.id }))}
            />
            <Action label="No" onClick={() => setConfirmDelete(false)} />
          </span>
        ) : (
          <span className="ml-auto">
            <Action label="Delete" danger onClick={() => setConfirmDelete(true)} />
          </span>
        )}
      </footer>
    </article>
  )
}
