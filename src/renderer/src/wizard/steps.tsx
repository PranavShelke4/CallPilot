/** The wizard's four steps (SPEC B4). Each edits part of the session draft. */
import { useEffect, useState, type ReactNode } from 'react'
import {
  ANSWER_FORMAT_LABELS,
  ANSWER_FORMATS,
  ANSWER_TONES,
  type AnswerFormat,
  type AnswerTone
} from '@shared/answers'
import { CODING_LANGUAGE_LABELS, CODING_LANGUAGES, type CodingLanguage } from '@shared/coding'
import {
  SESSION_TYPE_LABELS,
  SESSION_TYPES,
  type PlannedSessionInput,
  type SessionType
} from '@shared/home'
import type { LlmProviderId } from '@shared/llmModels'
import {
  DEPTH_LABELS,
  DEPTHS,
  EMPTY_DEAL,
  EMPTY_JD,
  isDealType,
  LANE_LABELS,
  LANE_MODELS,
  LANES,
  MAX_SESSION_INSTRUCTIONS,
  needsResume,
  ROUND_TYPES,
  sampleAnswer,
  SESSION_LANGUAGES,
  type DealContext,
  type Depth,
  type JdAnalysis,
  type ModelLane,
  type SessionStyle
} from '@shared/wizard'
import { Card, PillButton, Segmented, Select, Spinner, TextArea, Toggle } from '@ui'
import { bridge } from '../lib/bridge'
import { AnswerMarkdown } from '../overlay/answer/Markdown'
import { ResumePicker } from '../resumes/ResumePicker'
import { errorText } from '../resumes/useResumes'
import { ChipList } from './ChipList'

export type Draft = PlannedSessionInput & { style: SessionStyle }
export type SetDraft = (patch: Partial<Draft>) => void

export const INPUT =
  'cp-focus h-9 w-full rounded-control border border-glass-border bg-glass-strong px-3 text-body text-fg placeholder:text-subtle'

export function Field({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-label font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-caption text-subtle">{hint}</span>}
    </label>
  )
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// --- Step 1: Basics ---------------------------------------------------------------------------

export function BasicsStep({
  draft,
  set,
  when,
  setWhen
}: {
  draft: Draft
  set: SetDraft
  when: string
  setWhen: (v: string) => void
}) {
  const [companies, setCompanies] = useState<{ company: string; domain: string }[]>([])
  useEffect(() => {
    void bridge()
      .invoke('home:companies')
      .then(setCompanies)
      .catch(() => {})
  }, [])
  const interviewers = draft.interviewers ?? []
  const setInterviewer = (i: number, patch: Partial<{ name: string; linkedin: string }>) =>
    set({ interviewers: interviewers.map((x, j) => (j === i ? { ...x, ...patch } : x)) })

  return (
    <div className="grid gap-4">
      <Card title="What is it?">
        <Segmented<SessionType>
          label="Session type"
          value={draft.type}
          onChange={(type) => set({ type })}
          options={SESSION_TYPES.map((t) => ({ value: t, label: SESSION_TYPE_LABELS[t] }))}
        />
      </Card>
      <Card title="Who with">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Company name *">
            <input
              className={INPUT}
              list="wizard-companies"
              value={draft.company}
              onChange={(e) => {
                const company = e.target.value
                const known = companies.find(
                  (c) => c.company.toLowerCase() === company.trim().toLowerCase()
                )
                set({
                  company,
                  ...(known && !draft.companyDomain ? { companyDomain: known.domain } : {})
                })
              }}
              placeholder="Stripe"
              autoFocus
            />
            <datalist id="wizard-companies">
              {companies.map((c) => (
                <option key={c.company} value={c.company} />
              ))}
            </datalist>
          </Field>
          <Field label="Company website" hint="For the logo; guessed if empty.">
            <input
              className={INPUT}
              value={draft.companyDomain ?? ''}
              onChange={(e) => set({ companyDomain: e.target.value })}
              placeholder="stripe.com"
            />
          </Field>
          <Field label={isDealType(draft.type) ? 'Topic / deal' : 'Role'}>
            <input
              className={INPUT}
              value={draft.role}
              onChange={(e) => set({ role: e.target.value })}
              placeholder={
                isDealType(draft.type) ? 'Enterprise plan renewal' : 'Senior Software Engineer'
              }
            />
          </Field>
          <Field label="Round type">
            <Select
              label="Round type"
              value={draft.round ?? ''}
              onChange={(round) => set({ round })}
              options={[
                { value: '', label: 'Not set' },
                ...ROUND_TYPES.map((r) => ({ value: r, label: r }))
              ]}
            />
          </Field>
          <Field label="Language">
            <Select
              label="Language"
              value={draft.language ?? 'en'}
              onChange={(language) => set({ language })}
              options={SESSION_LANGUAGES.map((l) => ({ value: l.code, label: l.label }))}
            />
          </Field>
          <Field label="Scheduled time" hint="Optional.">
            <input
              type="datetime-local"
              className={INPUT}
              value={when}
              onChange={(e) => setWhen(e.target.value)}
            />
          </Field>
        </div>
      </Card>
      <Card
        title={isDealType(draft.type) ? 'People on the call' : 'Interviewer(s)'}
        actions={
          <PillButton
            label="+ Add"
            disabled={interviewers.length >= 10}
            onClick={() => set({ interviewers: [...interviewers, { name: '', linkedin: '' }] })}
          />
        }
      >
        {interviewers.length === 0 ? (
          <p className="text-label text-subtle">Optional. Names help the answers address people.</p>
        ) : (
          <div className="grid gap-2">
            {interviewers.map((x, i) => (
              <div key={i} className="grid grid-cols-[1fr_1.4fr_auto] gap-2">
                <input
                  className={INPUT}
                  aria-label={`Name ${i + 1}`}
                  value={x.name}
                  onChange={(e) => setInterviewer(i, { name: e.target.value })}
                  placeholder="Name"
                />
                <input
                  className={INPUT}
                  aria-label={`LinkedIn ${i + 1}`}
                  value={x.linkedin}
                  onChange={(e) => setInterviewer(i, { linkedin: e.target.value })}
                  placeholder="LinkedIn URL (optional)"
                />
                <PillButton
                  label="Remove"
                  onClick={() => set({ interviewers: interviewers.filter((_, j) => j !== i) })}
                />
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}

// --- Step 2: Resume ---------------------------------------------------------------------------

export function ResumeStep({ draft, set, isNew }: { draft: Draft; set: SetDraft; isNew: boolean }) {
  return (
    <Card
      title="Resume"
      description={
        needsResume(draft.type)
          ? 'Required for interviews: answers draw on your background.'
          : 'Optional: answers draw on your background.'
      }
    >
      <ResumePicker
        value={draft.resumeId ?? null}
        onChange={(resumeId) => set({ resumeId })}
        selectDefault={isNew}
      />
    </Card>
  )
}

// --- Step 3: Job description / deal context --------------------------------------------------

export function JobStep({ draft, set }: { draft: Draft; set: SetDraft }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<'import' | 'analyze' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [imported, setImported] = useState<string | null>(null)
  const jd = draft.jd ?? null
  const setJd = (patch: Partial<JdAnalysis>) => set({ jd: { ...(jd ?? EMPTY_JD), ...patch } })

  const importUrl = () => {
    setBusy('import')
    setError(null)
    bridge()
      .invoke('jd:import', { url })
      .then((r) => {
        set({ jdText: r.text })
        setImported(r.title || url)
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(null))
  }
  const analyze = () => {
    setBusy('analyze')
    setError(null)
    bridge()
      .invoke('jd:analyze', { text: draft.jdText ?? '' })
      .then((analysis) => set({ jd: analysis }))
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(null))
  }

  return (
    <div className="grid gap-4">
      <Card title="Job description" description="Paste it, or import it from the job page.">
        <div className="grid gap-3">
          <div className="flex gap-2">
            <input
              className={INPUT}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://company.com/careers/senior-engineer"
              aria-label="Job page URL"
              onKeyDown={(e) => e.key === 'Enter' && url.trim() && importUrl()}
            />
            <PillButton
              label="Import from URL"
              loading={busy === 'import'}
              disabled={!url.trim()}
              onClick={importUrl}
            />
          </div>
          {imported && <p className="text-caption text-success">Imported: {imported}</p>}
          <TextArea
            label="Job description"
            value={draft.jdText ?? ''}
            onChange={(jdText) => set({ jdText })}
            rows={10}
            maxLength={50_000}
            placeholder="Paste the job description"
          />
          <div className="flex items-center gap-3">
            <PillButton
              variant="accent"
              label={jd ? 'Analyze again' : 'Analyze'}
              loading={busy === 'analyze'}
              disabled={(draft.jdText ?? '').trim().length < 50}
              onClick={analyze}
            />
            <span className="text-label text-muted">
              Picks out must-haves, nice-to-haves, responsibilities, seniority and keywords.
            </span>
          </div>
          {error && (
            <p role="alert" className="text-label text-danger">
              {error}
            </p>
          )}
        </div>
      </Card>
      {jd && (
        <Card
          title="Analysis"
          description="Edit anything: remove a chip, or type and press Enter to add one."
        >
          <div className="grid gap-4">
            <Field label="Seniority">
              <input
                className={INPUT}
                value={jd.seniority}
                onChange={(e) => setJd({ seniority: e.target.value })}
              />
            </Field>
            <ChipList
              label="Must have"
              variant="jargon"
              values={jd.mustHave}
              onChange={(mustHave) => setJd({ mustHave })}
            />
            <ChipList
              label="Nice to have"
              values={jd.niceToHave}
              onChange={(niceToHave) => setJd({ niceToHave })}
            />
            <ChipList
              label="Responsibilities"
              values={jd.responsibilities}
              onChange={(responsibilities) => setJd({ responsibilities })}
            />
            <ChipList
              label="Keywords"
              variant="jargon"
              values={jd.keywords}
              onChange={(keywords) => setJd({ keywords })}
            />
          </div>
        </Card>
      )}
    </div>
  )
}

export function DealStep({ draft, set }: { draft: Draft; set: SetDraft }) {
  const deal = draft.deal ?? { ...EMPTY_DEAL, prospectCompany: draft.company }
  const setDeal = (patch: Partial<DealContext>) => set({ deal: { ...deal, ...patch } })
  return (
    <Card
      title="Deal context"
      description="Used to tailor pitches and handle objections on the call."
    >
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Prospect company">
            <input
              className={INPUT}
              value={deal.prospectCompany}
              onChange={(e) => setDeal({ prospectCompany: e.target.value })}
            />
          </Field>
          <Field label="Contact">
            <input
              className={INPUT}
              value={deal.contact}
              onChange={(e) => setDeal({ contact: e.target.value })}
              placeholder="Name, title"
            />
          </Field>
        </div>
        <ChipList
          label="Their pain points"
          variant="jargon"
          values={deal.painPoints}
          onChange={(painPoints) => setDeal({ painPoints })}
          placeholder="e.g. slow onboarding"
        />
        <TextArea
          label="Our product / offer"
          value={deal.offer}
          onChange={(offer) => setDeal({ offer })}
          rows={3}
          maxLength={5_000}
        />
        <TextArea
          label="Pricing notes"
          value={deal.pricingNotes}
          onChange={(pricingNotes) => setDeal({ pricingNotes })}
          rows={2}
          maxLength={5_000}
        />
        <ChipList
          label="Objections to expect"
          values={deal.objections}
          onChange={(objections) => setDeal({ objections })}
          placeholder="e.g. too expensive"
        />
      </div>
    </Card>
  )
}

// --- Step 4: Style ----------------------------------------------------------------------------

export function StyleStep({
  draft,
  set,
  provider
}: {
  draft: Draft
  set: SetDraft
  provider: LlmProviderId
}) {
  const style = draft.style
  const setStyle = (patch: Partial<SessionStyle>) => set({ style: { ...style, ...patch } })
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)] gap-4">
      <Card title="Answer style">
        <div className="grid gap-4">
          <Field label="Format">
            <Segmented<AnswerFormat>
              label="Format"
              value={style.format}
              onChange={(format) => setStyle({ format })}
              options={ANSWER_FORMATS.map((f) => ({ value: f, label: ANSWER_FORMAT_LABELS[f] }))}
            />
          </Field>
          <Field label="Depth">
            <Segmented<Depth>
              label="Depth"
              value={style.depth}
              onChange={(depth) => setStyle({ depth })}
              options={DEPTHS.map((d) => ({ value: d, label: DEPTH_LABELS[d] }))}
            />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Tone">
              <Select<AnswerTone>
                label="Tone"
                value={style.tone}
                onChange={(tone) => setStyle({ tone })}
                options={ANSWER_TONES.map((t) => ({ value: t, label: capitalize(t) }))}
              />
            </Field>
            <Field label="Coding language">
              <Select<CodingLanguage>
                label="Coding language"
                value={style.codingLanguage}
                onChange={(codingLanguage) => setStyle({ codingLanguage })}
                options={CODING_LANGUAGES.map((c) => ({
                  value: c,
                  label: CODING_LANGUAGE_LABELS[c]
                }))}
              />
            </Field>
          </div>
          <Field label="Model lane" hint={`Uses ${LANE_MODELS[provider][style.lane]}.`}>
            <Segmented<ModelLane>
              label="Model lane"
              value={style.lane}
              onChange={(lane) => setStyle({ lane })}
              options={LANES.map((l) => ({ value: l, label: LANE_LABELS[l] }))}
            />
          </Field>
          <Toggle
            checked={style.autoAnswer}
            onChange={(autoAnswer) => setStyle({ autoAnswer })}
            label="Auto Answer"
            description="Answer questions as soon as they're asked"
          />
          <TextArea
            label="Instructions for the AI"
            value={style.instructions}
            onChange={(instructions) => setStyle({ instructions })}
            maxLength={MAX_SESSION_INSTRUCTIONS}
            rows={5}
            placeholder="e.g. Keep answers under 40 seconds. Mention my payments experience. Never mention salary first."
          />
        </div>
      </Card>
      <Card title="Preview" description="A sample answer in this style.">
        <div className="text-body leading-relaxed text-fg">
          <AnswerMarkdown text={sampleAnswer(style, draft.type)} />
        </div>
      </Card>
    </div>
  )
}

export function Loading() {
  return (
    <div className="grid h-40 place-items-center">
      <Spinner size={20} />
    </div>
  )
}
