import { useCallback, useEffect, useState } from 'react'
import type { Resume } from '@shared/resumes'
import { bridge } from '../lib/bridge'

/** The saved resumes (undefined while loading, null without a database), kept up to date. */
export function useResumes(): { resumes: Resume[] | null | undefined; reload: () => void } {
  const [resumes, setResumes] = useState<Resume[] | null | undefined>(undefined)
  const reload = useCallback(() => {
    void bridge()
      .invoke('resumes:list')
      .then(setResumes)
      .catch(() => setResumes(null))
  }, [])
  useEffect(() => {
    reload()
    return bridge().on('resumes:changed', reload)
  }, [reload])
  return { resumes, reload }
}

/** The IPC error message without Electron's "Error invoking remote method…" prefix. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^.*Error: /, '') : String(error)
}
