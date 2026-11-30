/**
 * Dev only: a mock conversation, so the overlay's live question strip, level meter and
 * transcript drawer can be seen working without a call, microphone or speech-to-text key.
 *
 * "Them" speaks word by word (partials every ~250 ms, then a final), mostly questions; "Me"
 * answers briefly; pauses in between. Text goes through the real transcript pipeline (question
 * detector, history, drawer) and a matching "Them" level drives the meter.
 *
 * Toggled from the overlay's ⋮ menu ("Mock transcript (dev)"). Never runs in packaged builds.
 */
import { app } from 'electron'
import { broadcast } from '../ipc/streams'
import { createLogger } from '../logger'
import { injectTranscript } from '../stt'

const log = createLogger('mock-transcript')

const TURNS: { speaker: 'them' | 'me'; text: string }[] = [
  { speaker: 'them', text: 'Thanks for joining today, can you walk me through your last project?' },
  { speaker: 'me', text: 'Sure, I led the migration of our billing service to Postgres.' },
  { speaker: 'them', text: 'How did you handle the data backfill without any downtime?' },
  { speaker: 'me', text: 'We ran dual writes and a background copy with checksums.' },
  {
    speaker: 'them',
    text: 'Interesting. What would you do differently if you had to scale it ten times?'
  },
  { speaker: 'me', text: 'I would partition by tenant and move the reports to a replica.' },
  { speaker: 'them', text: 'And how would you design a rate limiter for our public API?' },
  { speaker: 'me', text: 'A token bucket per key in Redis, with a sliding window for bursts.' },
  { speaker: 'them', text: 'Okay great. Why are you looking to leave your current role?' }
]

const WORD_MS = 260
const PAUSE_MS = 1800

let running = false
let timers: ReturnType<typeof setTimeout>[] = []
let levelTimer: ReturnType<typeof setInterval> | undefined
let themSpeaking = false

export function isMockTranscriptRunning(): boolean {
  return running
}

export function setMockTranscript(on: boolean): boolean {
  if (app.isPackaged) throw new Error('The mock transcript is only available in development')
  if (on === running) return running
  running = on
  if (on) {
    log.info('Mock transcript started')
    levelTimer = setInterval(() => {
      // "Them" level: speech-like when speaking, near-silent otherwise.
      const rms = themSpeaking ? 0.04 + Math.random() * 0.12 : 0.0008 * Math.random()
      broadcast('level', { source: 'system', rms, peak: Math.min(1, rms * 2.5) })
    }, 100)
    playFrom(0)
  } else {
    log.info('Mock transcript stopped')
    for (const t of timers) clearTimeout(t)
    timers = []
    clearInterval(levelTimer)
    themSpeaking = false
    broadcast('level', { source: 'system', rms: 0, peak: 0 })
  }
  return running
}

function later(ms: number, fn: () => void): void {
  timers.push(setTimeout(fn, ms))
}

function playFrom(index: number): void {
  if (!running) return
  timers = []
  const turn = TURNS[index % TURNS.length]!
  const words = turn.text.split(' ')
  const start = Date.now()
  if (turn.speaker === 'them') themSpeaking = true
  words.forEach((_, i) => {
    later(WORD_MS * (i + 1), () =>
      injectTranscript(turn.speaker, 'partial', words.slice(0, i + 1).join(' '), start, Date.now())
    )
  })
  const done = WORD_MS * (words.length + 1)
  later(done, () => {
    injectTranscript(turn.speaker, 'final', turn.text, start, Date.now())
    themSpeaking = false
  })
  later(done + PAUSE_MS, () => playFrom(index + 1))
}
