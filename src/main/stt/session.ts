/**
 * One transcription session: a speech-to-text connection per audio source, turn events for
 * every provider, and automatic failover.
 *
 *   - Providers with their own turn detection (Deepgram Flux) report turns directly; for the
 *     others a TurnDetector per source produces the same start / eager / resumed / end events.
 *   - Failover: if the active provider fails (a fatal error, or FAILOVER_RECONNECTS reconnects
 *     in a row), or produces no partials for FAILOVER_STALL_MS while the audio shows speech,
 *     the session moves to the next provider in `chain`. Open turns are closed, the same
 *     sources reconnect on the new provider, and `sink.failover` is told (for the toast).
 *     Each provider in the chain is tried at most once per session.
 */
import type { AudioSource } from '@shared/audio'
import {
  FAILOVER_RECONNECTS,
  FAILOVER_STALL_MS,
  STT_PROVIDER_INFO,
  TURN_DETECTOR_DEFAULTS,
  TURN_PROVIDERS,
  type SttProviderId,
  type TurnTimings
} from '@shared/stt'
import { TurnDetector } from './turnDetector'
import type { SttEvents, SttProvider, SttStartOptions } from './types'

/** Voice this recent still counts as "the audio shows speech" for the stall check. */
const STALL_VOICE_RECENT_MS = 1000

export interface FailoverInfo {
  from: SttProviderId
  to: SttProviderId
  reason: string
}

export interface SttSessionSink {
  /** Results and turn events per source (the TurnManager's input). */
  event<E extends keyof SttEvents>(source: AudioSource, event: E, payload: SttEvents[E]): void
  failover(info: FailoverInfo): void
  /** Every provider in the chain failed for good. */
  exhausted(message: string): void
}

export interface SttSessionDeps {
  /** Providers to use, in order; the first is the primary. */
  chain: readonly SttProviderId[]
  createProvider(id: SttProviderId): SttProvider
  startOptions(source: AudioSource): SttStartOptions
  sink: SttSessionSink
  timings?: () => TurnTimings
  stallMs?: number
  maxReconnects?: number
  log?: { info(m: string): void; warn(m: string): void }
}

interface Entry {
  provider: SttProvider
  detector: TurnDetector | null
  /** False once replaced (failover) or stopped: its late events are ignored. */
  live: boolean
  open: boolean
  /** First voiced frame since the last result (stall check). */
  speechSince: number | null
  lastVoiceAt: number
}

export class SttSession {
  private index = 0
  private entries = new Map<AudioSource, Entry>()
  private stopped = false

  constructor(private readonly deps: SttSessionDeps) {
    if (deps.chain.length === 0) throw new Error('No speech-to-text provider to use')
  }

  get providerId(): SttProviderId {
    return this.deps.chain[this.index]!
  }

  get openSources(): AudioSource[] {
    return [...this.entries.keys()]
  }

  /** The source's connection, opened if needed. */
  ensure(source: AudioSource): SttProvider | null {
    if (this.stopped) return null
    const existing = this.entries.get(source)
    if (existing) return existing.provider
    return this.open(source).provider
  }

  private open(source: AudioSource): Entry {
    const id = this.providerId
    const provider = this.deps.createProvider(id)
    const native = TURN_PROVIDERS.includes(id)
    const entry: Entry = {
      provider,
      detector: null,
      live: true,
      open: false,
      speechSince: null,
      lastVoiceAt: 0
    }
    const current = () => entry.live
    const forward = <E extends keyof SttEvents>(event: E, payload: SttEvents[E]) => {
      if (current()) this.deps.sink.event(source, event, payload)
    }
    if (!native) {
      entry.detector = new TurnDetector(forward, this.deps.timings?.() ?? TURN_DETECTOR_DEFAULTS)
    }
    const result = () => {
      entry.speechSince = null
    }

    provider.on('partial', (p) => {
      if (!current()) return
      result()
      if (entry.detector) entry.detector.handlePartial(p)
      else forward('partial', p)
    })
    provider.on('final', (f) => {
      if (!current()) return
      result()
      if (entry.detector) entry.detector.handleFinal(f)
      else forward('final', f)
    })
    if (native) {
      provider.on('startOfTurn', (t) => forward('startOfTurn', t))
      provider.on('eagerEndOfTurn', (t) => forward('eagerEndOfTurn', t))
      provider.on('turnResumed', (t) => forward('turnResumed', t))
      provider.on('endOfTurn', (t) => forward('endOfTurn', t))
    }
    provider.on('status', (s) => {
      if (!current()) return
      entry.open = s.state === 'open'
      if (!entry.open) entry.speechSince = null
      forward('status', s)
      if (
        s.state === 'reconnecting' &&
        s.attempt >= (this.deps.maxReconnects ?? FAILOVER_RECONNECTS)
      ) {
        this.failover(`it failed to reconnect ${s.attempt} times`, false)
      }
    })
    provider.on('error', (e) => {
      if (!current()) return
      forward('error', e)
      if (e.fatal) this.failover(e.message, true)
    })

    this.entries.set(source, entry)
    void provider.start(this.deps.startOptions(source))
    return entry
  }

  push(source: AudioSource, pcm: Int16Array, capturedAt: number): void {
    this.ensure(source)?.pushAudio(pcm, capturedAt)
  }

  /** Every audio frame of a source: drives the TurnDetector and the stall check. */
  frame(source: AudioSource, voiced: boolean, at: number): void {
    const entry = this.entries.get(source)
    if (!entry) return
    entry.detector?.handleFrame(voiced, at)
    if (voiced && entry.open) {
      entry.speechSince ??= at
      entry.lastVoiceAt = at
    }
    const stallMs = this.deps.stallMs ?? FAILOVER_STALL_MS
    if (
      entry.speechSince !== null &&
      at - entry.speechSince >= stallMs &&
      at - entry.lastVoiceAt <= STALL_VOICE_RECENT_MS
    ) {
      entry.speechSince = null // checked once per stretch of speech
      this.failover(
        `no transcript for ${Math.round(stallMs / 1000)} s while you were talking`,
        false
      )
    }
  }

  flush(source: AudioSource): void {
    this.entries.get(source)?.provider.flush?.()
  }

  /**
   * The turn sensitivity changed: our TurnDetectors take the new timings, providers with their
   * own turn detection (Flux) their new thresholds (live, or on the next connection).
   */
  setTurnSensitivity(sensitivity: number, timings: TurnTimings): void {
    for (const entry of this.entries.values()) {
      entry.detector?.setTimings(timings)
      entry.provider.updateTurnSensitivity?.(sensitivity)
    }
  }

  /** New boost terms; true if every open connection took them live. */
  updateKeywords(keywords: string[]): boolean {
    const results = [...this.entries.values()].map(
      (e) => e.provider.updateKeywords?.(keywords) ?? false
    )
    return results.every(Boolean)
  }

  private failover(reason: string, fatal: boolean): void {
    if (this.stopped) return
    const from = this.providerId
    if (this.index + 1 >= this.deps.chain.length) {
      const message = `${STT_PROVIDER_INFO[from].label}: ${reason}`
      if (fatal) this.deps.sink.exhausted(message)
      else this.deps.log?.warn(`${message}; no other speech-to-text provider to switch to`)
      return
    }
    this.index++
    const to = this.providerId
    this.deps.log?.warn(
      `Speech-to-text failover: ${STT_PROVIDER_INFO[from].label} → ${STT_PROVIDER_INFO[to].label} (${reason})`
    )
    const old = [...this.entries.entries()]
    this.entries = new Map()
    for (const [source, entry] of old) {
      this.closeTurn(source, entry)
      entry.live = false
      void entry.provider.stop().catch(() => {})
    }
    for (const [source] of old) this.open(source)
    this.deps.sink.failover({ from, to, reason })
  }

  /** Ends the source's open turn before its provider is replaced, keeping what was said. */
  private closeTurn(source: AudioSource, entry: Entry): void {
    if (entry.detector) {
      entry.detector.endTurn('failover')
      return
    }
    const now = Date.now()
    this.deps.sink.event(source, 'final', {
      text: '',
      start: now,
      end: now,
      confidence: 0,
      endOfUtterance: true
    })
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    const old = [...this.entries.values()]
    this.entries.clear()
    // Results that arrive while closing still go to the transcript.
    await Promise.all(old.map((e) => e.provider.stop().catch(() => {})))
    for (const entry of old) entry.live = false
  }
}
