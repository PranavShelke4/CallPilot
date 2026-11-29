import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { backoffDelay, BACKOFF_MAX_MS } from './backoff'
import {
  DEVICE_CHANGE_RESTART_MS,
  STABLE_MS,
  AudioCapture,
  type CaptureEvent,
  type WorkerHost
} from './capture'

describe('backoffDelay', () => {
  const noJitter = () => 0.5

  it('doubles from 1s and caps at 30s', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map((n) => backoffDelay(n, noJitter))).toEqual([
      1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000
    ])
  })

  it('adds at most +-20% jitter', () => {
    expect(backoffDelay(3, () => 0)).toBe(3200)
    expect(backoffDelay(3, () => 1)).toBe(4800)
    expect(backoffDelay(50, () => 1)).toBe(BACKOFF_MAX_MS * 1.2)
  })
})

describe('AudioCapture', () => {
  let host: {
    ensure: Mock<WorkerHost['ensure']>
    send: Mock<WorkerHost['send']>
    destroy: Mock<WorkerHost['destroy']>
  }
  let events: CaptureEvent[]
  let capture: AudioCapture
  const log = { info: vi.fn(), warn: vi.fn() }

  /** Lets the ensure() promise resolve so the queued 'start' is sent. */
  const flush = () => vi.advanceTimersByTimeAsync(0)
  const starts = () => host.send.mock.calls.filter(([c]) => c === 'start').length

  beforeEach(() => {
    vi.useFakeTimers()
    host = {
      ensure: vi.fn<WorkerHost['ensure']>(async () => {}),
      send: vi.fn<WorkerHost['send']>(),
      destroy: vi.fn<WorkerHost['destroy']>()
    }
    events = []
    capture = new AudioCapture(
      'system',
      host,
      (e) => events.push(e),
      log,
      () => 0.5
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts the worker once and reports capturing', async () => {
    capture.start()
    capture.start()
    await flush()
    expect(starts()).toBe(1)

    capture.handleStatus({ state: 'capturing' })
    expect(events).toEqual([{ type: 'capturing' }])
  })

  it('retries failures with growing delays', async () => {
    capture.start()
    await flush()

    capture.handleStatus({ state: 'failed', code: 'ended' })
    expect(events.at(-1)).toMatchObject({
      type: 'failed',
      code: 'ended',
      failures: 1,
      retryInMs: 1000
    })
    await vi.advanceTimersByTimeAsync(999)
    expect(starts()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(starts()).toBe(2)

    capture.handleStatus({ state: 'failed', code: 'device-busy' })
    expect(events.at(-1)).toMatchObject({ failures: 2, retryInMs: 2000 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(starts()).toBe(3)

    capture.handleStatus({ state: 'failed', code: 'no-audio' })
    expect(events.at(-1)).toMatchObject({
      failures: 3,
      retryInMs: 4000,
      message: expect.stringMatching(/No audio output device/)
    })
  })

  it('restarts quickly on a device change without counting a failure', async () => {
    capture.start()
    await flush()
    capture.handleStatus({ state: 'failed', code: 'device-changed' })

    expect(events.filter((e) => e.type === 'failed')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(DEVICE_CHANGE_RESTART_MS)
    expect(starts()).toBe(2)

    capture.handleStatus({ state: 'failed', code: 'ended' })
    expect(events.at(-1)).toMatchObject({ failures: 1 }) // still the first real failure
  })

  it('resets the failure count after stable capture', async () => {
    capture.start()
    await flush()
    capture.handleStatus({ state: 'failed', code: 'ended' })
    await vi.advanceTimersByTimeAsync(1000)
    capture.handleStatus({ state: 'capturing' })
    await vi.advanceTimersByTimeAsync(STABLE_MS)

    capture.handleStatus({ state: 'failed', code: 'ended' })
    expect(events.at(-1)).toMatchObject({ failures: 1, retryInMs: 1000 })
  })

  it('does not reset the count if capture fails again before it is stable', async () => {
    capture.start()
    await flush()
    capture.handleStatus({ state: 'failed', code: 'ended' })
    await vi.advanceTimersByTimeAsync(1000)
    capture.handleStatus({ state: 'capturing' })
    await vi.advanceTimersByTimeAsync(STABLE_MS - 1)
    capture.handleStatus({ state: 'failed', code: 'ended' })
    expect(events.at(-1)).toMatchObject({ failures: 2 })
  })

  it('recreates a crashed worker', async () => {
    capture.start()
    await flush()
    capture.handleWorkerGone()
    expect(host.destroy).toHaveBeenCalled()
    expect(events.at(-1)).toMatchObject({ code: 'worker-crashed', failures: 1 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(host.ensure).toHaveBeenCalledTimes(2)
    expect(starts()).toBe(2)
  })

  it('treats a worker that fails to load as a crash', async () => {
    host.ensure = vi.fn<WorkerHost['ensure']>(async () => Promise.reject(new Error('load failed')))
    capture.start()
    await flush()
    expect(events.at(-1)).toMatchObject({ code: 'worker-crashed' })
  })

  it('stops gracefully and cancels a pending restart', async () => {
    capture.start()
    await flush()
    capture.handleStatus({ state: 'failed', code: 'ended' })
    capture.stop()
    expect(host.send).toHaveBeenLastCalledWith('stop')

    await vi.advanceTimersByTimeAsync(60_000)
    expect(starts()).toBe(1)
    capture.handleStatus({ state: 'stopped' })
    expect(events.at(-1)).toEqual({ type: 'stopped' })
  })

  it('ignores failures after stopping', async () => {
    capture.start()
    await flush()
    capture.stop()
    capture.handleStatus({ state: 'failed', code: 'ended' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(events.some((e) => e.type === 'failed')).toBe(false)
    expect(starts()).toBe(1)
  })

  it('stops a capture that came up after stop was requested', async () => {
    capture.start()
    await flush()
    capture.stop()
    host.send.mockClear()
    capture.handleStatus({ state: 'capturing' })
    expect(host.send).toHaveBeenCalledWith('stop')
    expect(events.some((e) => e.type === 'capturing')).toBe(false)
  })

  it('hard stop destroys the worker immediately (panic)', async () => {
    capture.start()
    await flush()
    capture.handleStatus({ state: 'failed', code: 'ended' })
    capture.hardStop()
    expect(host.destroy).toHaveBeenCalled()
    expect(capture.active).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(starts()).toBe(1)
  })
})

describe('AudioCapture (mic)', () => {
  it('uses microphone-specific error messages', async () => {
    vi.useFakeTimers()
    const events: CaptureEvent[] = []
    const host = {
      ensure: vi.fn<WorkerHost['ensure']>(async () => {}),
      send: vi.fn<WorkerHost['send']>(),
      destroy: vi.fn<WorkerHost['destroy']>()
    }
    const mic = new AudioCapture('mic', host, (e) => events.push(e), {
      info: vi.fn(),
      warn: vi.fn()
    })
    mic.start()
    await vi.advanceTimersByTimeAsync(0)
    mic.handleStatus({ state: 'failed', code: 'denied' })
    expect(events.at(-1)).toMatchObject({
      message: expect.stringMatching(/Privacy & security > Microphone/)
    })
    mic.handleStatus({ state: 'failed', code: 'no-audio' })
    expect(events.at(-1)).toMatchObject({ message: 'No microphone found.' })
    vi.useRealTimers()
  })
})
