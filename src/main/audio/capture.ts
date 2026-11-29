/**
 * Keeps system-audio capture running while CallPilot is listening.
 *
 * The audio worker reports its status; on failure this schedules a restart with
 * exponential backoff (device changes restart quickly without counting as failures).
 * After STABLE_MS of uninterrupted capture the failure count resets. Electron access
 * goes through the injected WorkerHost, so the restart logic is unit-testable.
 */
import { CAPTURE_ERROR_MESSAGES, type CaptureErrorCode, type CaptureStatus } from '@shared/audio'
import { backoffDelay } from './backoff'

export interface WorkerHost {
  /** Creates the worker if needed and resolves once it can receive commands. */
  ensure(): Promise<void>
  send(command: 'start' | 'stop'): void
  /** Hard stop: kills the worker (and any capture) immediately. */
  destroy(): void
}

export type CaptureEvent =
  | { type: 'capturing' }
  | { type: 'stopped' }
  | {
      type: 'failed'
      code: CaptureErrorCode
      message: string
      /** Consecutive failures, counting this one. */
      failures: number
      retryInMs: number
    }

export interface CaptureLog {
  info(message: string): void
  warn(message: string): void
}

/** Uninterrupted capture needed before the failure count resets. */
export const STABLE_MS = 20_000
/** Restart delay after the output device changes. */
export const DEVICE_CHANGE_RESTART_MS = 750

export class SystemAudioCapture {
  private wanted = false
  private failures = 0
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private stableTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly host: WorkerHost,
    private readonly onEvent: (event: CaptureEvent) => void,
    private readonly log: CaptureLog,
    private readonly random: () => number = Math.random
  ) {}

  get active(): boolean {
    return this.wanted
  }

  start(): void {
    if (this.wanted) return
    this.wanted = true
    this.failures = 0
    this.launch()
  }

  /** Graceful stop: the worker tears down its stream and context. */
  stop(): void {
    if (!this.wanted) return
    this.wanted = false
    this.clearTimers()
    this.host.send('stop')
  }

  /** Immediate stop for Panic: destroys the worker, no questions asked. */
  hardStop(): void {
    this.wanted = false
    this.clearTimers()
    this.host.destroy()
  }

  /** Status reported by the audio worker. */
  handleStatus(status: CaptureStatus): void {
    if (status.state === 'capturing') {
      if (!this.wanted) {
        this.host.send('stop') // a start that finished after we stopped
        return
      }
      this.log.info('System audio capture running')
      clearTimeout(this.stableTimer)
      this.stableTimer = setTimeout(() => {
        this.failures = 0
      }, STABLE_MS)
      this.onEvent({ type: 'capturing' })
      return
    }
    if (status.state === 'stopped') {
      if (!this.wanted) this.onEvent({ type: 'stopped' })
      return
    }
    this.handleFailure(status.code, status.detail)
  }

  /** The worker window crashed or closed unexpectedly. */
  handleWorkerGone(): void {
    this.handleFailure('worker-crashed')
  }

  private handleFailure(code: CaptureErrorCode, detail?: string): void {
    if (!this.wanted) return
    clearTimeout(this.stableTimer)
    clearTimeout(this.restartTimer)

    if (code === 'device-changed') {
      this.log.info('Audio output device changed; restarting capture')
      this.restartTimer = setTimeout(() => this.launch(), DEVICE_CHANGE_RESTART_MS)
      return
    }

    this.failures++
    const retryInMs = backoffDelay(this.failures, this.random)
    const message = CAPTURE_ERROR_MESSAGES[code]
    this.log.warn(
      `System audio capture failed (${code}${detail ? `: ${detail}` : ''}); ` +
        `retry ${this.failures} in ${Math.round(retryInMs / 100) / 10}s`
    )
    if (code === 'worker-crashed') this.host.destroy()
    this.onEvent({ type: 'failed', code, message, failures: this.failures, retryInMs })
    this.restartTimer = setTimeout(() => this.launch(), retryInMs)
  }

  private launch(): void {
    if (!this.wanted) return
    this.host
      .ensure()
      .then(() => {
        if (this.wanted) this.host.send('start')
      })
      .catch(() => this.handleFailure('worker-crashed'))
  }

  private clearTimers(): void {
    clearTimeout(this.restartTimer)
    clearTimeout(this.stableTimer)
    this.restartTimer = undefined
    this.stableTimer = undefined
  }
}
