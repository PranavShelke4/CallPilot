/** Prep pack generation (started when the wizard's job description step is done). */

export type PrepState = 'queued' | 'running' | 'done' | 'error'

export interface PrepProgress {
  sessionId: string
  state: PrepState
  /** 0..1 */
  progress: number
  /** Short text for the wizard's progress chip. */
  message: string
}
