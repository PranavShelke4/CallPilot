/**
 * Meeting detection (setting meetingDetection, off by default). Every 5 s the visible windows
 * (title + process) are listed and matched against Zoom, Teams, Webex and Google Meet
 * (src/shared/meetings.ts). On Windows a long-lived helper calls EnumWindows (windowList.ts):
 * a few ms of CPU per check. Elsewhere desktopCapturer lists titles (~55 ms of CPU a call), so
 * it checks every 20 s. A check that costs more than 1% of its interval doubles the interval.
 *
 * A meeting starts → a small prompt (bottom right, kept out of screen shares): start CallPilot,
 * with the best "Ready to start" session preselected. It ends (gone for ~30 s) while a session
 * is running → offer to end the session and open the report.
 */
import { basename, extname } from 'node:path'
import { performance } from 'node:perf_hooks'
import { app, BrowserWindow, desktopCapturer, screen } from 'electron'
import { IpcChannels } from '@shared/ipc'
import {
  detectMeeting,
  MAX_POLL_MS,
  MEETING_APP_LABELS,
  MeetingTracker,
  pickSession,
  POLL_MS,
  SLOW_CHECK_MS,
  type MeetingPrompt,
  type WindowEntry
} from '@shared/meetings'
import { endSessionWithNotes, getAppState, setListening, startPlannedSession } from '../appState'
import { sendEvent } from '../ipc/events'
import { createLogger } from '../logger'
import { listHomeSessions } from '../sessions/home'
import { getSettings, onSettingsChanged } from '../settings'
import { loadPage, secureWebPreferences } from '../windows/common'
import { WindowsWindowLister } from './windowList'

const log = createLogger('meetings')

const tracker = new MeetingTracker()
let timer: ReturnType<typeof setTimeout> | null = null
const onWindows = process.platform === 'win32'
/** Off Windows, listing windows is costly: check less often. */
const BASE_MS = onWindows ? POLL_MS : MAX_POLL_MS
let interval = BASE_MS
let lister: WindowsWindowLister | null = null
let lastHelperCpu: number | null = null
/** Recent cost per check (ms, smoothed: Windows counts CPU in ~16 ms ticks). */
let avgCost: number | null = null
/** CallPilot's own process name (its windows are skipped). */
const OWN_PROCESS = basename(process.execPath, extname(process.execPath)).toLowerCase()
let running = false
let prompt: MeetingPrompt | null = null
let promptWin: BrowserWindow | null = null

/** The visible windows without CallPilot's own, and the CPU the check cost (ms; null: unknown). */
async function listWindows(): Promise<{ windows: WindowEntry[]; cpuMs: number | null }> {
  if (onWindows) {
    lister ??= new WindowsWindowLister()
    const { windows, cpuMs } = await lister.list()
    const cost = cpuMs !== null && lastHelperCpu !== null ? cpuMs - lastHelperCpu : null
    lastHelperCpu = cpuMs
    return { windows: windows.filter((w) => w.process.toLowerCase() !== OWN_PROCESS), cpuMs: cost }
  }
  const own = new Set(
    BrowserWindow.getAllWindows()
      .filter((w) => !w.isDestroyed())
      .map((w) => w.getMediaSourceId())
  )
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false
  })
  return {
    windows: sources.filter((s) => !own.has(s.id)).map((s) => ({ title: s.name, process: '' })),
    cpuMs: null
  }
}

async function check(): Promise<void> {
  const started = performance.now()
  let found: Awaited<ReturnType<typeof listWindows>>
  try {
    found = await listWindows()
  } catch (error) {
    log.warn(`Couldn't list windows: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  // The helper's CPU time when known; otherwise the wall time (an upper bound for our part).
  const cost = found.cpuMs ?? performance.now() - started
  avgCost = avgCost === null ? cost : avgCost * 0.7 + cost * 0.3
  const budget = (interval * SLOW_CHECK_MS) / POLL_MS // 1% of the interval
  if (avgCost > budget && interval < MAX_POLL_MS) {
    interval = Math.min(MAX_POLL_MS, interval * 2)
    log.info(`Window checks cost ~${Math.round(avgCost)} ms: checking every ${interval / 1000} s`)
  } else if (avgCost < SLOW_CHECK_MS / 2 && interval > BASE_MS) {
    interval = Math.max(BASE_MS, interval / 2)
  }
  const event = tracker.update(detectMeeting(found.windows))
  if (!event) return
  const label = MEETING_APP_LABELS[event.meeting.app]
  if (event.type === 'started') {
    log.info(`Meeting detected (${label})`)
    // Already in a session: nothing to start (the end is offered later).
    if (getAppState().listening) return
    const sessions = (await listHomeSessions().catch(() => null)) ?? []
    const ready = sessions.filter((s) => s.status === 'ready')
    const selectedId = pickSession(ready, event.meeting.title, Date.now())
    const label2 = (s: (typeof ready)[number]) =>
      [s.company, s.role, s.round].filter(Boolean).join(' · ') || s.title
    const ordered = selectedId
      ? [...ready.filter((s) => s.id === selectedId), ...ready.filter((s) => s.id !== selectedId)]
      : ready
    showPrompt({
      kind: 'start',
      app: event.meeting.app,
      sessions: ordered.slice(0, 20).map((s) => ({ id: s.id, label: label2(s) })),
      selectedId
    })
  } else {
    log.info(`Meeting ended (${label})`)
    if (prompt?.kind === 'start') closePrompt()
    if (getAppState().listening) showPrompt({ kind: 'end', app: event.meeting.app })
  }
}

function schedule(): void {
  if (!running) return
  timer = setTimeout(() => {
    void check().finally(schedule)
  }, interval)
}

function start(): void {
  if (running) return
  running = true
  interval = BASE_MS
  tracker.reset()
  log.info('Meeting detection on')
  schedule()
}

function stop(): void {
  if (!running) return
  running = false
  if (timer) clearTimeout(timer)
  timer = null
  tracker.reset()
  lister?.dispose()
  lister = null
  lastHelperCpu = null
  avgCost = null
  closePrompt()
  log.info('Meeting detection off')
}

// --- the prompt window -----------------------------------------------------------------------

const PROMPT_SIZE = { width: 380, height: 176 }

function showPrompt(next: MeetingPrompt): void {
  prompt = next
  if (promptWin && !promptWin.isDestroyed()) {
    sendEvent(promptWin.webContents, IpcChannels.events.MeetingPromptChanged, next)
    promptWin.showInactive()
    return
  }
  const area = screen.getPrimaryDisplay().workArea
  const win = new BrowserWindow({
    ...PROMPT_SIZE,
    x: area.x + area.width - PROMPT_SIZE.width - 16,
    y: area.y + area.height - PROMPT_SIZE.height - 16,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    title: 'CallPilot · Meeting',
    webPreferences: secureWebPreferences()
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  // It appears during a meeting: keep it out of screen shares and recordings.
  win.setContentProtection(true)
  win.once('ready-to-show', () => win.showInactive())
  win.on('closed', () => {
    if (promptWin === win) {
      promptWin = null
      prompt = null
    }
  })
  promptWin = win
  loadPage(win, 'meeting')
}

function closePrompt(): void {
  prompt = null
  if (promptWin && !promptWin.isDestroyed()) promptWin.close()
  promptWin = null
}

export function getMeetingPrompt(): MeetingPrompt | null {
  return prompt
}

export type MeetingAction = 'start' | 'dismiss' | 'end' | 'keep'

/** The prompt's buttons. Dismiss / Keep going just close it (asked again next meeting). */
export async function respondToMeeting(action: MeetingAction, sessionId?: string): Promise<void> {
  const current = prompt
  closePrompt()
  if (!current) return
  if (action === 'start' && current.kind === 'start') {
    if (sessionId) await startPlannedSession(sessionId)
    else setListening(true) // a session without a plan
  } else if (action === 'end' && current.kind === 'end' && getAppState().listening) {
    await endSessionWithNotes()
  }
}

/** Starts or stops with the setting. */
export function initMeetingDetection(): void {
  app.on('will-quit', () => stop())
  if (getSettings().meetingDetection) start()
  onSettingsChanged((next, previous) => {
    if (next.meetingDetection === previous.meetingDetection) return
    if (next.meetingDetection) start()
    else stop()
  })
}
