/**
 * Prep packs: briefs, likely questions, drafted answers... per session, generated in the
 * background once the wizard's job description step is done.
 *
 * This module runs the jobs and reports progress (the wizard's chip, `prep:progress`); the
 * generator itself plugs in with `setPrepGenerator` (it comes with the prep pack spec). Until
 * then a started job stays "queued".
 */
import { BrowserWindow } from 'electron'
import { IpcChannels } from '@shared/ipc'
import type { PrepProgress } from '@shared/prep'
import { getDb } from '../db/mongo'
import { sendEvent } from '../ipc/events'
import { createLogger } from '../logger'

const log = createLogger('prep')

export type PrepGenerator = (
  sessionId: string,
  report: (progress: number, message: string) => void,
  signal: AbortSignal
) => Promise<void>

let generator: PrepGenerator | null = null
const jobs = new Map<string, { status: PrepProgress; abort: AbortController }>()

export function setPrepGenerator(fn: PrepGenerator): void {
  generator = fn
}

function publish(status: PrepProgress): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.PrepProgress, status)
  }
  void getDb()
    .then((db) =>
      db
        ?.collection('sessions')
        .updateOne(
          { _id: status.sessionId as never },
          { $set: { prep_status: status.state, prep_message: status.message } }
        )
    )
    .catch(() => {})
}

export function prepStatus(sessionId: string): PrepProgress | null {
  return jobs.get(sessionId)?.status ?? null
}

/** Starts (or restarts) prep pack generation for a session. */
export function startPrep(sessionId: string): PrepProgress {
  jobs.get(sessionId)?.abort.abort()
  const abort = new AbortController()
  const set = (s: Omit<PrepProgress, 'sessionId'>) => {
    const status = { sessionId, ...s }
    const job = jobs.get(sessionId)
    if (job?.abort !== abort) return // superseded by a newer start
    job.status = status
    publish(status)
  }
  const queued: PrepProgress = {
    sessionId,
    state: 'queued',
    progress: 0,
    message: 'Prep pack queued'
  }
  jobs.set(sessionId, { status: queued, abort })
  publish(queued)
  log.info('Prep pack queued')

  const run = generator
  if (run) {
    void (async () => {
      set({ state: 'running', progress: 0, message: 'Preparing…' })
      try {
        await run(
          sessionId,
          (progress, message) => set({ state: 'running', progress, message }),
          abort.signal
        )
        set({ state: 'done', progress: 1, message: 'Prep pack ready' })
      } catch (error) {
        if (abort.signal.aborted) return
        set({
          state: 'error',
          progress: 0,
          message: error instanceof Error ? error.message : 'Prep pack failed'
        })
      }
    })()
  }
  return queued
}
