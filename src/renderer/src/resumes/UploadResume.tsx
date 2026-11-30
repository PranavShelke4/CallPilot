/**
 * Upload a resume in two steps: drop or pick a file (PDF, DOCX, TXT) -> review the parsed text
 * -> "Analyse and save" (the AI extracts the profile).
 */
import { useRef, useState, type DragEvent } from 'react'
import { MAX_RESUME_BYTES, RESUME_EXTENSIONS, type Resume } from '@shared/resumes'
import { cx, PillButton, Spinner, TextArea } from '@ui'
import { bridge } from '../lib/bridge'
import { errorText } from './useResumes'

type Step =
  | { kind: 'pick' }
  | { kind: 'reading'; name: string }
  | { kind: 'review'; fileName: string; fileType: Resume['fileType']; text: string }
  | { kind: 'analysing'; fileName: string }

export function UploadResume({
  onDone,
  onCancel,
  compact = false
}: {
  onDone: (resume: Resume) => void
  onCancel?: () => void
  /** Smaller drop zone (inside the ResumePicker). */
  compact?: boolean
}) {
  const [step, setStep] = useState<Step>({ kind: 'pick' })
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const read = async (file: File) => {
    setError(null)
    if (!RESUME_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext))) {
      setError('Use a PDF, DOCX or text file.')
      return
    }
    if (file.size > MAX_RESUME_BYTES) {
      setError('The file is larger than 10 MB.')
      return
    }
    setStep({ kind: 'reading', name: file.name })
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      const parsed = await bridge().invoke('resumes:parse', { name: file.name, data })
      setStep({ kind: 'review', ...parsed })
    } catch (e) {
      setError(errorText(e))
      setStep({ kind: 'pick' })
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) void read(file)
  }

  const save = (review: Extract<Step, { kind: 'review' }>) => {
    setStep({ kind: 'analysing', fileName: review.fileName })
    setError(null)
    bridge()
      .invoke('resumes:create', {
        fileName: review.fileName,
        fileType: review.fileType,
        text: review.text
      })
      .then(onDone)
      .catch((e: unknown) => {
        setError(errorText(e))
        setStep(review)
      })
  }

  if (step.kind === 'review') {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-label text-muted">
          Check the text read from <span className="text-fg">{step.fileName}</span>. Fix anything
          that came out wrong, then analyse it.
        </p>
        <TextArea
          label="Parsed text"
          value={step.text}
          onChange={(text) => setStep({ ...step, text })}
          rows={compact ? 8 : 14}
          maxLength={200_000}
        />
        {error && (
          <p role="alert" className="text-label text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <PillButton label="Back" onClick={() => setStep({ kind: 'pick' })} />
          <PillButton
            variant="accent"
            label="Analyse and save"
            disabled={step.text.trim().length < 40}
            onClick={() => save(step)}
          />
        </div>
      </div>
    )
  }

  if (step.kind === 'reading' || step.kind === 'analysing') {
    return (
      <div className="flex items-center gap-3 rounded-card border border-glass-border bg-glass-strong p-6 text-body text-muted">
        <Spinner size={18} />
        {step.kind === 'reading'
          ? `Reading ${step.name}…`
          : 'Analysing: name, experience, skills and a first-person summary…'}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cx(
          'cp-focus grid cursor-pointer place-items-center rounded-card border-2 border-dashed text-center transition-colors',
          compact ? 'p-5' : 'p-10',
          dragging ? 'border-accent bg-accent/10' : 'border-glass-border hover:bg-hover'
        )}
      >
        <div>
          <p className="text-body font-medium text-fg">Drop a resume here, or click to choose</p>
          <p className="mt-1 text-label text-muted">PDF, DOCX or TXT · up to 10 MB</p>
        </div>
      </div>
      <input
        ref={input}
        type="file"
        accept=".pdf,.docx,.txt,.md"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void read(file)
        }}
      />
      {error && (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      )}
      {onCancel && (
        <div className="flex justify-end">
          <PillButton label="Cancel" onClick={onCancel} />
        </div>
      )}
    </div>
  )
}
