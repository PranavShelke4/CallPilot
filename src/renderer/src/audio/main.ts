/**
 * Hidden audio worker page: owns system-audio capture.
 *
 * Main sends `audio:control` start/stop. On start: getDisplayMedia (main answers with
 * WASAPI loopback audio), drop the video track, run the audio through the PCM16
 * worklet, and forward each 100 ms chunk to main with `audio:chunk`. Problems are
 * reported with `audio:status`; main decides when to restart.
 */
import type { CaptureErrorCode, CaptureStatus } from '@shared/audio'
import type { PcmChunk } from './dsp'
import workletUrl from './pcm-worklet?worker&url'

const PROCESSOR_NAME = 'callpilot-pcm16' // must match pcm-worklet.ts

let stream: MediaStream | null = null
let context: AudioContext | null = null
let seq = 0
let starting = false

const bridge = () => window.callpilot

function report(status: CaptureStatus): void {
  void bridge()
    .invoke('audio:status', status)
    .catch(() => {})
}

function codeFor(error: unknown): CaptureErrorCode {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no-audio'
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotReadableError' || name === 'AbortError') return 'device-busy'
  return 'unknown'
}

async function teardown(): Promise<void> {
  stream?.getTracks().forEach((t) => {
    t.onended = null
    t.stop()
  })
  stream = null
  const ctx = context
  context = null
  if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => {})
}

async function fail(code: CaptureErrorCode, detail?: string): Promise<void> {
  await teardown()
  report({ state: 'failed', code, detail })
}

async function start(): Promise<void> {
  if (stream || starting) return
  starting = true
  try {
    let media: MediaStream
    try {
      media = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        // Raw meeting audio: this voice processing is meant for microphones and would
        // distort (or cancel parts of) what the other people say.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      })
    } catch (error) {
      return await fail(codeFor(error), error instanceof Error ? error.message : String(error))
    }
    stream = media

    // Only the audio is wanted: stop the screen video immediately.
    for (const track of media.getVideoTracks()) {
      track.stop()
      media.removeTrack(track)
    }
    const track = media.getAudioTracks()[0]
    if (!track) return await fail('no-audio', 'The capture has no audio track')
    track.onended = () => void fail('ended', 'The audio track ended')

    const ctx = new AudioContext({ latencyHint: 'interactive' })
    context = ctx
    try {
      await ctx.audioWorklet.addModule(workletUrl)
    } catch (error) {
      return await fail('worklet-failed', error instanceof Error ? error.message : String(error))
    }
    const source = ctx.createMediaStreamSource(media)
    const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1]
    })
    seq = 0
    node.port.onmessage = (event: MessageEvent<PcmChunk>) => {
      const { pcm, rms, peak } = event.data
      void bridge()
        .invoke('audio:chunk', {
          source: 'system',
          seq: seq++,
          sampleRate: 16_000,
          pcm,
          rms,
          peak,
          timestamp: Date.now()
        })
        .catch(() => {})
    }
    // The worklet writes no output (silence); the connection to the destination keeps
    // the graph pulling audio through it.
    source.connect(node).connect(ctx.destination)
    await ctx.resume()
    report({ state: 'capturing' })
  } finally {
    starting = false
  }
}

async function stop(): Promise<void> {
  await teardown()
  report({ state: 'stopped' })
}

// The default output device changed (headset plugged in, speakers switched): the loopback
// stays on the old device, so ask main to restart onto the new one.
navigator.mediaDevices.addEventListener('devicechange', () => {
  if (stream) void fail('device-changed')
})

bridge().on('audio:control', ({ command }) => {
  if (command === 'start') void start()
  else void stop()
})

window.addEventListener('beforeunload', () => void teardown())
