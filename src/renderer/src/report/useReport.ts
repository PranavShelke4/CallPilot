import { useCallback, useEffect, useState } from 'react'
import type { ReportBundle } from '@shared/report'
import { bridge } from '../lib/bridge'

/** The error text without Electron's "Error invoking remote method …" prefix. */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

/** The Report window's data: loads it and reloads when main says the report changed. */
export function useReport(id: string) {
  const [bundle, setBundle] = useState<ReportBundle | null>(null)
  const [error, setError] = useState<string | null>(id ? null : 'No session selected.')

  const reload = useCallback(() => {
    if (!id) return Promise.resolve()
    return bridge()
      .invoke('report:get', { id })
      .then((b) => {
        setBundle(b)
        setError(null)
      })
      .catch((e: unknown) => setError(errorText(e)))
  }, [id])

  useEffect(() => {
    if (!id) return
    void reload()
    return bridge().on('report:changed', ({ sessionId }) => {
      if (sessionId === id) void reload()
    })
  }, [id, reload])

  return { bundle, setBundle, error, reload }
}
