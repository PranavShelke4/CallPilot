/**
 * Hidden audio worker page: owns all audio capture.
 *
 * Two independent pipelines, one per source:
 *   - system: getDisplayMedia (main answers with WASAPI loopback), video dropped, raw audio
 *   - mic: getUserMedia with echo cancellation and auto gain (noise suppression off: it
 *     cut soft or distant speech, so the user's voice wasn't always detected)
 * Each runs its own AudioContext + PCM16 worklet and sends 40 ms frames to main over its
 * own MessagePort stream ("audio:them" for system audio, "audio:me" for the mic), so the
 * transcript can tell "Them" from "Me". Levels for the meters go separately, every 50 ms,
 * on "audio:level".
 * Main sends `audio:control` start/stop per source and decides when to restart.
 */
import type { AudioControl, AudioSource, CaptureErrorCode, CaptureState } from '@shared/audio'
import { AUDIO_FRAME_STREAMS } from '@shared/audio'
import type { WorkletMessage } from '@shared/dsp'
import type { StreamName } from '@shared/streams'
import workletUrl from './pcm-worklet?worker&url'

const PROCESSOR_NAME = 'callpilot-pcm16' // must match pcm-worklet.ts

const bridge = () => window.callpilot

/** Frames and levels go to main over MessagePort streams, not one IPC call each. Opened on first use. */
type WorkerStream = 'audio:them' | 'audio:me' | 'audio:level'
const opened = new Map<StreamName, ReturnType<typeof window.callpilot.stream<WorkerStream>>>()
function workerStream<N extends WorkerStream>(
  name: N
): ReturnType<typeof window.callpilot.stream<N>> {
  let s = opened.get(name)
  if (!s) {
    s = bridge().stream(name)
    opened.set(name, s)
  }
  return s as ReturnType<typeof window.callpilot.stream<N>>
}

function codeFor(error: unknown): CaptureErrorCode {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no-audio'
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotReadableError' || name === 'AbortError') return 'device-busy'
  return 'unknown'
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

class Pipeline {
  private stream: MediaStream | null = null
  private context: AudioContext | null = null
  private starting = false
  private seq = 0
  /** For the mic: the requested device (null = Windows default). */
  deviceId: string | null = null

  constructor(
    readonly source: AudioSource,
    private readonly acquire: (pipeline: Pipeline) => Promise<MediaStream>
  ) {}

  get running(): boolean {
    return this.stream !== null
  }

  private report(state: CaptureState): void {
    void bridge()
      .invoke('audio:status', { ...state, source: this.source })
      .catch(() => {})
  }

  private async teardown(): Promise<void> {
    this.stream?.getTracks().forEach((t) => {
      t.onended = null
      t.stop()
    })
    this.stream = null
    const ctx = this.context
    this.context = null
    if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => {})
  }

  async fail(code: CaptureErrorCode, detail?: string): Promise<void> {
    await this.teardown()
    this.report({ state: 'failed', code, detail })
  }

  async start(): Promise<void> {
    if (this.stream || this.starting) return
    this.starting = true
    try {
      let media: MediaStream
      try {
        media = await this.acquire(this)
      } catch (error) {
        return await this.fail(codeFor(error), message(error))
      }
      this.stream = media

      const track = media.getAudioTracks()[0]
      if (!track) return await this.fail('no-audio', 'The capture has no audio track')
      track.onended = () => void this.fail('ended', 'The audio track ended')

      const ctx = new AudioContext({ latencyHint: 'interactive' })
      this.context = ctx
      try {
        await ctx.audioWorklet.addModule(workletUrl)
      } catch (error) {
        return await this.fail('worklet-failed', message(error))
      }
      const input = ctx.createMediaStreamSource(media)
      const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1]
      })
      this.seq = 0
      const frames = workerStream(AUDIO_FRAME_STREAMS[this.source])
      const levels = workerStream('audio:level')
      node.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
        const msg = event.data
        if (msg.type === 'level') {
          levels.post({ source: this.source, rms: msg.rms, peak: msg.peak })
          return
        }
        const { pcm, rms, peak } = msg
        frames.post({
          source: this.source,
          seq: this.seq++,
          sampleRate: 16_000,
          pcm,
          rms,
          peak,
          timestamp: Date.now()
        })
      }
      // The worklet outputs silence; connecting it to the destination keeps it pulling audio.
      input.connect(node).connect(ctx.destination)
      await ctx.resume()
      this.report({ state: 'capturing' })
    } finally {
      this.starting = false
    }
  }

  async stop(): Promise<void> {
    await this.teardown()
    this.report({ state: 'stopped' })
  }
}

const pipelines: Record<AudioSource, Pipeline> = {
  system: new Pipeline('system', async () => {
    const media = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      // Raw meeting audio: mic-style processing would distort the other people's voices.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    })
    // Only the audio is wanted: stop the screen video immediately.
    for (const track of media.getVideoTracks()) {
      track.stop()
      media.removeTrack(track)
    }
    return media
  }),
  mic: new Pipeline('mic', (pipeline) =>
    navigator.mediaDevices.getUserMedia({
      audio: {
        // "ideal": if the chosen mic is unplugged, fall back to the default instead of failing.
        ...(pipeline.deviceId ? { deviceId: { ideal: pipeline.deviceId } } : {}),
        // Echo cancellation stops the other side's voice (from speakers) being transcribed
        // as "Me"; auto gain keeps quiet mics above the voice gate. Noise suppression is off:
        // it removed soft or distant speech along with the noise.
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true
      }
    })
  )
}

// A device was added or removed. The system loopback stays on the old output device, and
// a mic on "default" stays on the old default, so ask main to restart them.
navigator.mediaDevices.addEventListener('devicechange', () => {
  if (pipelines.system.running) void pipelines.system.fail('device-changed')
  if (pipelines.mic.running && !pipelines.mic.deviceId) void pipelines.mic.fail('device-changed')
})

bridge().on('audio:control', (control: AudioControl) => {
  const pipeline = pipelines[control.source]
  if (control.command === 'start') {
    pipeline.deviceId = control.deviceId ?? null
    void pipeline.start()
  } else {
    void pipeline.stop()
  }
})

window.addEventListener('beforeunload', () => {
  void pipelines.system.stop()
  void pipelines.mic.stop()
})
