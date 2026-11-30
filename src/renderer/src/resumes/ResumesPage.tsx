/** Home > Resumes: upload (drag-drop), the resume cards, and a preview / edit dialog. */
import { useState } from 'react'
import type { Resume } from '@shared/resumes'
import { Card, PillButton, Spinner } from '@ui'
import { bridge } from '../lib/bridge'
import { ResumeCard } from './ResumeCard'
import { ResumePreview } from './ResumePreview'
import { UploadResume } from './UploadResume'
import { useResumes } from './useResumes'

export function ResumesPage() {
  const { resumes } = useResumes()
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState<Resume | null>(null)

  const showUpload = uploading || resumes?.length === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 px-8 py-6">
      <header className="flex items-center gap-4">
        <h1 className="text-heading font-semibold text-fg">Resumes</h1>
        <span className="flex-1" />
        {resumes && resumes.length > 0 && !uploading && (
          <PillButton variant="accent" label="Upload resume" onClick={() => setUploading(true)} />
        )}
      </header>

      {resumes === undefined ? (
        <div className="grid flex-1 place-items-center">
          <Spinner size={24} />
        </div>
      ) : resumes === null ? (
        <div className="grid flex-1 place-items-center text-center">
          <div className="max-w-sm">
            <p className="text-title font-semibold">Connect a database to keep resumes</p>
            <p className="mt-1 text-body text-muted">
              Resumes are saved in MongoDB. Add your connection string in Settings &gt; API keys.
            </p>
            <div className="mt-4 flex justify-center">
              <PillButton
                label="Open Settings"
                onClick={() => void bridge().invoke('window:openSettings')}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="overlay-scroll -mr-2 min-h-0 flex-1 space-y-5 overflow-y-auto pr-2">
          {showUpload && (
            <Card
              title="Add a resume"
              description="CallPilot reads it, then the AI writes a first-person summary and picks out your skills and experience. You can edit them afterwards."
            >
              <UploadResume
                onDone={(r) => {
                  setUploading(false)
                  setPreview(r)
                }}
                {...(resumes.length > 0 ? { onCancel: () => setUploading(false) } : {})}
              />
            </Card>
          )}
          {resumes.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
              {resumes.map((r) => (
                <ResumeCard key={r.id} resume={r} onPreview={() => setPreview(r)} />
              ))}
            </div>
          )}
        </div>
      )}

      {preview && <ResumePreview resume={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}
