import { createLogger } from '../logger'

const log = createLogger('audio')

/**
 * Stops every active audio capture immediately (used by the Panic shortcut).
 *
 * Audio capture is not built yet, so there is nothing to stop. When it is, this
 * must synchronously halt all capture streams before returning.
 */
export function pauseAllCapture(): void {
  log.info('Pause all audio capture requested (no capture is running yet)')
}
