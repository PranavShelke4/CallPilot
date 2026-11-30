/** A resume in full, with the headline, summary and skills editable. */
import { useState } from 'react'
import type { Resume } from '@shared/resumes'
import { Chip, GlassPanel, PillButton, TextArea } from '@ui'
import { bridge } from '../lib/bridge'
import { errorText } from './useResumes'

export function ResumePreview({ resume, onClose }: { resume: Resume; onClose: () => void }) {
  const [headline, setHeadline] = useState(resume.headline)
  const [summary, setSummary] = useState(resume.summary)
  const [skills, setSkills] = useState(resume.skills)
  const [newSkill, setNewSkill] = useState('')
  const [busy, setBusy] = useState<'save' | 'analyse' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showText, setShowText] = useState(false)

  const dirty =
    headline !== resume.headline ||
    summary !== resume.summary ||
    skills.join() !== resume.skills.join()

  const addSkill = () => {
    const s = newSkill.trim()
    if (s && !skills.some((x) => x.toLowerCase() === s.toLowerCase())) setSkills([...skills, s])
    setNewSkill('')
  }
  const save = () => {
    setBusy('save')
    setError(null)
    bridge()
      .invoke('resumes:update', { id: resume.id, patch: { headline, summary, skills } })
      .then(onClose)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(null))
  }
  const reanalyse = () => {
    setBusy('analyse')
    setError(null)
    bridge()
      .invoke('resumes:reanalyse', { id: resume.id })
      .then((r) => {
        setHeadline(r.headline)
        setSummary(r.summary)
        setSkills(r.skills)
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(null))
  }

  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-black/50 p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Resume: ${resume.label}`}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <GlassPanel strong padded={false} className="flex max-h-full w-full max-w-3xl flex-col">
        <header className="flex items-start gap-3 border-b border-glass-border px-6 py-4">
          <div className="flex-1">
            <h2 className="text-title font-semibold">{resume.name || resume.label}</h2>
            <p className="text-label text-muted">
              {resume.fileName}
              {resume.yearsExperience !== null ? ` · ${resume.yearsExperience} years` : ''}
            </p>
          </div>
          <PillButton label="Close" onClick={onClose} />
        </header>

        <div className="overlay-scroll flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {resume.analysisError && (
            <div
              role="alert"
              className="flex items-center gap-3 rounded-card bg-warning/15 px-3 py-2 text-label text-warning"
            >
              <span className="flex-1">Not analysed yet: {resume.analysisError}</span>
              <PillButton label="Analyse again" loading={busy === 'analyse'} onClick={reanalyse} />
            </div>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-label font-medium text-muted">Headline</span>
            <input
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              className="cp-focus h-9 rounded-control border border-glass-border bg-glass-strong px-3 text-body text-fg"
            />
          </label>

          <TextArea
            label="Summary (first person, used to answer as you)"
            value={summary}
            onChange={setSummary}
            maxLength={3200}
            rows={7}
          />

          <div className="flex flex-col gap-2">
            <span className="text-label font-medium text-muted">Skills</span>
            <div className="flex flex-wrap gap-1.5">
              {skills.map((s) => (
                <Chip key={s} onRemove={() => setSkills(skills.filter((x) => x !== s))}>
                  {s}
                </Chip>
              ))}
              <input
                value={newSkill}
                onChange={(e) => setNewSkill(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault()
                    addSkill()
                  }
                }}
                onBlur={addSkill}
                placeholder="Add a skill"
                aria-label="Add a skill"
                className="cp-focus h-6 w-32 rounded-pill border border-glass-border bg-transparent px-2.5 text-label text-fg placeholder:text-subtle"
              />
            </div>
          </div>

          {resume.roles.length > 0 && (
            <section>
              <h3 className="mb-2 text-label font-semibold text-muted uppercase">Experience</h3>
              <ul className="space-y-3">
                {resume.roles.map((r, i) => (
                  <li key={i}>
                    <p className="text-body font-medium text-fg">
                      {r.title}
                      {r.company && <span className="text-muted"> · {r.company}</span>}
                      {r.dates && <span className="text-subtle"> · {r.dates}</span>}
                    </p>
                    <ul className="mt-1 list-disc pl-5 text-label text-muted">
                      {r.highlights.map((h, j) => (
                        <li key={j}>{h}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {resume.projects.length > 0 && (
            <section>
              <h3 className="mb-2 text-label font-semibold text-muted uppercase">Projects</h3>
              <ul className="list-disc pl-5 text-label text-muted">
                {resume.projects.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </section>
          )}
          {resume.education && (
            <section>
              <h3 className="mb-1 text-label font-semibold text-muted uppercase">Education</h3>
              <p className="text-label text-muted">{resume.education}</p>
            </section>
          )}
          <section>
            <button
              type="button"
              onClick={() => setShowText((v) => !v)}
              className="cp-focus text-label font-medium text-accent"
            >
              {showText ? 'Hide' : 'Show'} the parsed text
            </button>
            {showText && (
              <pre className="mt-2 max-h-64 overflow-auto rounded-card bg-glass p-3 text-caption whitespace-pre-wrap text-muted">
                {resume.parsedText}
              </pre>
            )}
          </section>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-glass-border px-6 py-3">
          {error && (
            <span role="alert" className="mr-auto text-label text-danger">
              {error}
            </span>
          )}
          {!resume.analysisError && (
            <PillButton label="Analyse again" loading={busy === 'analyse'} onClick={reanalyse} />
          )}
          <PillButton
            variant="accent"
            label="Save"
            disabled={!dirty}
            loading={busy === 'save'}
            onClick={save}
          />
        </footer>
      </GlassPanel>
    </div>
  )
}
