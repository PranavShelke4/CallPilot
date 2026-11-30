/**
 * Dev only: hooks for the performance harness (`npm run perf`, scripts/perf/).
 *
 * With CALLPILOT_PERF=1 in an unpackaged build, this puts `__callpilotPerf` on the main
 * process's global object. The harness reaches it through the Node inspector (--inspect) to
 * sample CPU, memory and IPC rates and to start/stop listening. Packaged builds never install
 * it.
 */
import { app, screen } from 'electron'
import {
  getOverlayWindow,
  moveOverlayBy,
  setOverlayCollapsed,
  setOverlayTall,
  setOverlayWidth,
  snapUnderWebcam
} from './windows'
import { setListening } from './appState'
import { latencySummary } from './latency'
import { dropTestDatabase } from './db/mongo'
import { prepareAudioWorker } from './audio'
import { ipcStats } from './ipc/stats'
import { createLogger } from './logger'
import { cpus } from 'node:os'

const log = createLogger('perf')

export interface PerfSample {
  /** Date.now() of the sample. */
  at: number
  /** CPU since the previous sample, all app processes: % of one core. */
  cpuCorePct: number
  /** The same as a share of the whole machine (what Task Manager shows). */
  cpuMachinePct: number
  /** Private memory of all app processes, MB (Task Manager's "Memory" column). */
  ramMB: number
  /** Working set of all app processes, MB (counts memory they share once per process). */
  workingSetMB: number
  /** Main-process JavaScript heap in use, MB. */
  mainHeapMB: number
  /** IPC messages per second since the previous sample. */
  ipcInPerSec: number
  ipcOutPerSec: number
  /** MessagePort stream messages per second (audio in; transcript and tokens out). */
  streamInPerSec: number
  streamOutPerSec: number
  ipcTotals: typeof ipcStats
  processes: { type: string; name: string; cpuCorePct: number; ramMB: number }[]
  /** Renderer/child processes that died since start (crashes, OOM). */
  processesGone: string[]
}

export function installPerfHooks(): void {
  if (app.isPackaged || process.env['CALLPILOT_PERF'] !== '1') return
  const cores = cpus().length
  const gone: string[] = []
  app.on('render-process-gone', (_e, wc, details) => {
    gone.push(`renderer ${wc.getURL().split('/').pop() ?? ''}: ${details.reason}`)
  })
  app.on('child-process-gone', (_e, details) => {
    gone.push(`${details.type}: ${details.reason}`)
  })

  let previous: {
    at: number
    cpu: Map<number, number>
    invokes: number
    events: number
    streamIn: number
    streamOut: number
  } | null = null

  const sample = (): PerfSample => {
    const now = Date.now()
    const metrics = app.getAppMetrics()
    const cpu = new Map<number, number>()
    const processes: PerfSample['processes'] = []
    let coreSeconds = 0
    let ramKB = 0
    let workingKB = 0
    const elapsed = previous ? (now - previous.at) / 1000 : 0
    for (const m of metrics) {
      // Seconds of CPU since the process started (falls back to the interval average).
      const total = m.cpu.cumulativeCPUUsage
      let used = 0
      if (total !== undefined) {
        cpu.set(m.pid, total)
        const before = previous?.cpu.get(m.pid)
        used = before === undefined ? 0 : Math.max(0, total - before)
      } else if (elapsed > 0) {
        used = (m.cpu.percentCPUUsage / 100) * elapsed
      }
      coreSeconds += used
      // Private bytes (Windows) leaves out memory shared between the app's processes.
      const privateKB = m.memory.privateBytes ?? m.memory.workingSetSize
      ramKB += privateKB
      workingKB += m.memory.workingSetSize
      processes.push({
        type: m.type,
        name: m.name ?? m.serviceName ?? '',
        cpuCorePct: elapsed > 0 ? round((used / elapsed) * 100) : 0,
        ramMB: round(privateKB / 1024)
      })
    }
    const corePct = elapsed > 0 ? (coreSeconds / elapsed) * 100 : 0
    const result: PerfSample = {
      at: now,
      cpuCorePct: round(corePct),
      cpuMachinePct: round(corePct / cores),
      ramMB: round(ramKB / 1024),
      workingSetMB: round(workingKB / 1024),
      mainHeapMB: round(process.memoryUsage().heapUsed / 1024 / 1024),
      ipcInPerSec: elapsed > 0 ? round((ipcStats.invokes - previous!.invokes) / elapsed) : 0,
      ipcOutPerSec: elapsed > 0 ? round((ipcStats.events - previous!.events) / elapsed) : 0,
      streamInPerSec: elapsed > 0 ? round((ipcStats.streamIn - previous!.streamIn) / elapsed) : 0,
      streamOutPerSec:
        elapsed > 0 ? round((ipcStats.streamOut - previous!.streamOut) / elapsed) : 0,
      ipcTotals: { ...ipcStats },
      processes,
      processesGone: [...gone]
    }
    previous = { at: now, cpu, ...ipcStats }
    return result
  }

  ;(globalThis as Record<string, unknown>)['__callpilotPerf'] = {
    sample,
    setListening: (on: boolean) => setListening(on),
    /** Opens the hidden audio worker without capturing (end-to-end tests of its stream). */
    openAudioWorker: () => prepareAudioWorker(),
    /** Latency marks per answer (src/main/latency.ts). */
    latency: () => latencySummary(),
    /** Overlay geometry checks (scripts/windows/dpi-check.mjs): no key presses needed. */
    overlay: {
      bounds: () => {
        const win = getOverlayWindow()
        if (!win) return null
        const dip = win.getBounds()
        const display = screen.getDisplayMatching(dip)
        return {
          dip,
          px: process.platform === 'win32' ? screen.dipToScreenRect(win, dip) : dip,
          workArea: display.workArea,
          scale: display.scaleFactor
        }
      },
      moveBy: (dx: number, dy: number) => moveOverlayBy(dx, dy),
      collapse: (on: boolean) => setOverlayCollapsed(on),
      tall: (on: boolean) => setOverlayTall(on),
      width: (w: number) => setOverlayWidth(w),
      snapUnderWebcam: () => snapUnderWebcam()
    },
    /** Drops the test database (CALLPILOT_DB_NAME, never the real one). */
    dropTestDatabase: () => dropTestDatabase(),
    /** A normal quit (saves the overlay's bounds). */
    quit: () => app.quit(),
    cores
  }
  log.warn('Performance hooks installed (CALLPILOT_PERF=1)')
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}
