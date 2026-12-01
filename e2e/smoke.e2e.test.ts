/**
 * Smoke test: starts the built app with its own data folder (your real settings and keys are
 * never touched; CALLPILOT_PERF=1 also keeps it off your global shortcuts), then checks:
 *   - the overlay opens with an isolated, sandboxed renderer
 *   - audio frames from the hidden audio worker reach main over their MessagePort stream
 *   - other windows can't open the audio streams
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const electron = join(
  root,
  'node_modules/electron/dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron'
)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const address = s.address()
      s.close(() => r(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

interface Target {
  type: string
  url: string
  webSocketDebuggerUrl: string
}

async function findTarget(port: number, match: (t: Target) => boolean): Promise<Target> {
  for (let i = 0; i < 120; i++) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[]
      const t = list.find(match)
      if (t) return t
    } catch {
      // not up yet
    }
    await sleep(250)
  }
  throw new Error(`No debug target on port ${port}`)
}

async function evaluate(target: Target, expression: string): Promise<unknown> {
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  const reply = await new Promise<{ result?: { result?: { value?: unknown } } }>((r) => {
    ws.addEventListener('message', (m) => {
      const data = JSON.parse(String(m.data)) as { id?: number }
      if (data.id === 1) r(data)
    })
    ws.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true }
      })
    )
  })
  ws.close()
  return reply.result?.result?.value
}

describe('CallPilot app', () => {
  let app: ChildProcess
  let port: number
  let inspectPort: number
  let userData: string
  let main: Target

  beforeAll(async () => {
    userData = mkdtempSync(join(tmpdir(), 'callpilot-e2e-'))
    port = await freePort()
    inspectPort = await freePort()
    const env = {
      ...process.env,
      CALLPILOT_USER_DATA: userData,
      CALLPILOT_LOG_LEVEL: 'warn',
      CALLPILOT_PERF: '1'
    }
    delete env['ELECTRON_RENDERER_URL']
    app = spawn(electron, [`--inspect=${inspectPort}`, '.', `--remote-debugging-port=${port}`], {
      cwd: root,
      env,
      stdio: 'ignore'
    })
    main = await findTarget(inspectPort, (t) => t.type === 'node')
  })

  afterAll(async () => {
    app?.kill()
    await sleep(1000)
    rmSync(userData, { recursive: true, force: true })
  })

  it('opens the overlay with an isolated, sandboxed renderer', async () => {
    const overlay = await findTarget(
      port,
      (t) => t.type === 'page' && t.url.includes('overlay.html')
    )
    await sleep(1000)
    const probe = (await evaluate(
      overlay,
      `JSON.stringify({ bridge: typeof window.callpilot, require: typeof require, process: typeof process })`
    )) as string
    expect(JSON.parse(probe)).toEqual({
      bridge: 'object',
      require: 'undefined',
      process: 'undefined'
    })
  })

  it('carries audio frames from the audio worker to main over a MessagePort', async () => {
    for (let i = 0; i < 40 && !(await evaluate(main, '!!globalThis.__callpilotPerf')); i++) {
      await sleep(250)
    }
    await evaluate(main, 'globalThis.__callpilotPerf.openAudioWorker()')
    const worker = await findTarget(port, (t) => t.url.includes('audio.html'))
    const count = async () =>
      (
        (await evaluate(main, 'globalThis.__callpilotPerf.sample().ipcTotals')) as {
          streamIn: number
        }
      ).streamIn
    const before = await count()
    await evaluate(
      worker,
      `(() => {
        const them = window.callpilot.stream('audio:them')
        for (let seq = 0; seq < 4; seq++) {
          them.post({ source: 'system', seq, sampleRate: 16000, pcm: new Int16Array(640), rms: 0, peak: 0, timestamp: Date.now() })
        }
        window.callpilot.stream('audio:level').post({ source: 'system', rms: 0.1, peak: 0.2 })
        // Dropped by main's validation: a malformed frame, and a mic frame on the "Them" stream.
        them.post({ source: 'system', seq: 9, sampleRate: 8000, pcm: new Int16Array(3), rms: 0, peak: 0, timestamp: 0 })
        them.post({ source: 'mic', seq: 10, sampleRate: 16000, pcm: new Int16Array(640), rms: 0, peak: 0, timestamp: 0 })
        return true
      })()`
    )
    let after = before
    for (let i = 0; i < 40 && after - before < 5; i++) {
      await sleep(100)
      after = await count()
    }
    expect(after - before).toBe(5)
  })

  it('refuses the audio streams to other windows', async () => {
    const overlay = await findTarget(
      port,
      (t) => t.type === 'page' && t.url.includes('overlay.html')
    )
    const error = await evaluate(
      overlay,
      `window.callpilot.invoke('stream:open', { name: 'audio:them' }).then(() => 'opened', (e) => e.message)`
    )
    expect(String(error)).toMatch(/isn't available to this window/)
  })
})
