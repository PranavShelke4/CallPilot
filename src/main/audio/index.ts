import { createLogger } from '../logger'

const log = createLogger('audio')

/**
 * Starts capturing meeting audio (used by Start listening).
 *
 * Audio capture is not built yet; this only records the request.
 */
export function startCapture(): void {
  log.info('Start audio capture requested (capture is not built yet)')
}

/**
 * Stops every active audio capture immediately (used by the Panic shortcut).
 *
 * Audio capture is not built yet, so there is nothing to stop. When it is, this
 * must synchronously halt all capture streams before returning.
 */
export function pauseAllCapture(): void {
  log.info('Pause all audio capture requested (no capture is running yet)')
}
