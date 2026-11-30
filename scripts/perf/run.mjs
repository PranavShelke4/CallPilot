// CallPilot performance harness: `npm run perf` (see scripts/perf/README.md).
//
// Soak (default): builds the app, starts it with its own data folder, feeds a looping WAV
// through the real pipeline against local mock providers, and for --minutes of listening logs
// CPU %, RAM and the IPC message rate every --interval seconds. Questions are asked on a timer
// and answered by Auto Answer; the time from the end of each question to the first answer
// token on screen is measured. Mid-session the network is dropped (twice: cut, then a silent
// blackhole) to check that speech-to-text reconnects and the transcript resumes.
//
// Real latency (--real N): N questions answered by your real AI provider (keys copied from
// your CallPilot data folder, read-only), mock speech-to-text, no soak.
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { questionAt, startChaosProxy, startMockLlm, startMockStt } from './mocks.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// --- options ---------------------------------------------------------------------------------
const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  if (i === -1) return fallback
  const v = argv[i + 1]
  return v === undefined || v.startsWith('--') ? true : v
}
const REAL = arg('real', false) === false ? 0 : Number(arg('real', 20)) || 20
const opts = {
  minutes: Number(arg('minutes', 60)),
  idleSeconds: Number(arg('idle', 60)),
  interval: Number(arg('interval', 10)),
  questionEvery: Number(arg('question-every', REAL ? 12 : 45)),
  llmTtftMs: Number(arg('llm-ttft', 0)),
  chaosSeconds: Number(arg('chaos-seconds', 10)),
  chaos: arg('no-chaos', false) === false,
  build: arg('no-build', false) === false,
  out: arg(
    'out',
    join(root, 'perf-results', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))
  )
}
const TARGETS = {
  idleCpu: 2,
  listeningCpu: 8,
  ramMB: 350,
  p50: 1800,
  p95: 3000,
  ramSlope: 15,
  heapSlope: 5
}

mkdirSync(opts.out, { recursive: true })
const logLines = []
const say = (...parts) => {
  const line = parts.join(' ')
  logLines.push(line)
  console.log(line)
}

// --- helpers ---------------------------------------------------------------------------------
function freePort() {
  return new Promise((r) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => r(port))
    })
  })
}

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((r, j) => {
    ws.addEventListener('open', r)
    ws.addEventListener('error', j)
  })
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d)
      pending.delete(d.id)
    }
  })
  // Every call times out, so a window that closed or hung can't stall the run.
  const send = (method, params = {}) =>
    new Promise((r, j) => {
      const n = ++id
      const timer = setTimeout(() => {
        pending.delete(n)
        j(new Error(`${method} timed out`))
      }, 15_000)
      pending.set(n, (d) => {
        clearTimeout(timer)
        r(d)
      })
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  const evaluate = async (expression) => {
    const res = (
      await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    ).result
    if (res?.exceptionDetails)
      throw new Error(
        res.exceptionDetails.exception?.description?.split('\n')[0] ?? 'evaluate failed'
      )
    return res?.result?.value
  }
  return { send, evaluate, close: () => ws.close() }
}

async function target(port, match, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const t = list.find(match)
      if (t) return cdp(t.webSocketDebuggerUrl)
    } catch {
      // not up yet
    }
    await sleep(250)
  }
  throw new Error(`No debug target on port ${port}`)
}

const quantile = (xs, q) => {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  const i = (s.length - 1) * q
  return s[Math.floor(i)] + (s[Math.ceil(i)] - s[Math.floor(i)]) * (i - Math.floor(i))
}
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)
/** Least-squares slope of y over x. */
const slope = (pts) => {
  if (pts.length < 3) return 0
  const mx = mean(pts.map((p) => p[0]))
  const my = mean(pts.map((p) => p[1]))
  const num = pts.reduce((a, [x, y]) => a + (x - mx) * (y - my), 0)
  const den = pts.reduce((a, [x]) => a + (x - mx) ** 2, 0)
  return den ? num / den : 0
}
const f1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : '-')
const f0 = (n) => (Number.isFinite(n) ? Math.round(n).toString() : '-')
const pass = (ok) => (ok ? 'PASS' : 'FAIL')
function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)))
  const line = (cells) => '| ' + cells.map((c, i) => String(c).padEnd(widths[i])).join(' | ') + ' |'
  return [
    line(headers),
    '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|',
    ...rows.map(line)
  ].join('\n')
}

/** 16 kHz PCM16 mono: 9 s of "speech" (a tone the voice gate passes), 2 s of silence. */
function writeWav(path) {
  const rate = 16000
  const n = rate * 11
  const data = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) {
    const voiced = i < rate * 9
    const v = voiced
      ? Math.sin((2 * Math.PI * 220 * i) / rate) * 3000 +
        Math.sin((2 * Math.PI * 660 * i) / rate) * 1500
      : 0
    data.writeInt16LE(Math.round(v), i * 2)
  }
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(data.length, 40)
  writeFileSync(path, Buffer.concat([h, data]))
}

// Runs in the overlay: records when each answer starts, its first token arrives, and the
// frame after that is painted.
const PROBE = `(() => {
  if (window.__perf) return true
  const p = (window.__perf = { answers: {}, detected: [] })
  window.callpilot.on('assist:questionDetected', (q) => p.detected.push({ question: q.question, detectedAt: q.detectedAt, receivedAt: Date.now() }))
  window.callpilot.stream('assist').onMessage((e) => {
    if (e.type === 'started') p.answers[e.entry.id] = { id: e.entry.id, question: e.entry.question, startedAt: Date.now() }
    else if (e.type === 'delta') {
      const a = p.answers[e.id]
      if (!a || a.firstDeltaAt) return
      a.firstDeltaAt = Date.now()
      let done = false
      const mark = () => { if (!done) { done = true; a.paintedAt = Date.now() } }
      requestAnimationFrame(() => requestAnimationFrame(mark))
      setTimeout(() => { if (!done) { a.paintFallback = true; mark() } }, 250)
    } else if (e.type === 'state') {
      const a = p.answers[e.id]
      if (a) { a.state = e.state; if (e.error) a.error = e.error }
    }
  })
  return true
})()`

// --- setup -----------------------------------------------------------------------------------
if (opts.build) {
  say('Building the app (electron-vite build)...')
  const b = spawnSync('npx', ['electron-vite', 'build'], {
    cwd: root,
    stdio: 'inherit',
    shell: true
  })
  if (b.status !== 0) process.exit(b.status ?? 1)
}

const userData = mkdtempSync(join(tmpdir(), 'callpilot-perf-'))
const wav = join(userData, 'perf-speech.wav')
writeWav(wav)

let realLlm = null
if (REAL) {
  // Read-only copy of your AI key(s) and the encryption key file into the test folder.
  const real = join(process.env.APPDATA ?? '', 'CallPilot')
  const settings = JSON.parse(readFileSync(join(real, 'settings.json'), 'utf8'))
  const provider = settings.llmProvider ?? 'anthropic'
  const keys = JSON.parse(readFileSync(join(real, 'keys.json'), 'utf8'))
  if (!keys.keys?.[provider])
    throw new Error(`No ${provider} key saved in CallPilot; add it in Settings first`)
  writeFileSync(
    join(userData, 'keys.json'),
    JSON.stringify({ version: 1, keys: { [provider]: keys.keys[provider] } })
  )
  copyFileSync(join(real, 'Local State'), join(userData, 'Local State'))
  realLlm = {
    llmProvider: provider,
    llmModel: settings.llmModel ?? '',
    answerLength: settings.answerLength,
    answerFormat: settings.answerFormat,
    sessionMode: settings.sessionMode
  }
}

const questionsSent = []
let questionIndex = 0
let nextQuestionAt = Infinity
const stt = await startMockStt({
  root,
  askNow: () => {
    if (Date.now() < nextQuestionAt) return null
    if (REAL && questionIndex >= REAL) return null
    nextQuestionAt = Date.now() + opts.questionEvery * 1000
    return questionAt(questionIndex++)
  },
  onQuestionSent: (text, at) => questionsSent.push({ text, sentAt: at })
})
const llm = await startMockLlm({ ttftMs: opts.llmTtftMs })
const sttProxy = await startChaosProxy(stt.port)
const llmProxy = await startChaosProxy(llm.port)

const inspectPort = await freePort()
const debugPort = await freePort()
const env = {
  ...process.env,
  CALLPILOT_PERF: '1',
  CALLPILOT_USER_DATA: userData,
  CALLPILOT_FAKE_AUDIO: wav,
  CALLPILOT_STT_URL: `ws://127.0.0.1:${sttProxy.port}/v1/listen`,
  CALLPILOT_LOG_LEVEL: 'info'
}
for (const k of [
  'CALLPILOT_LLM_URL',
  'CALLPILOT_DB_NAME',
  'CALLPILOT_AUDIO_DUMP',
  'ELECTRON_RENDERER_URL'
])
  delete env[k]
if (!REAL) env.CALLPILOT_LLM_URL = `http://127.0.0.1:${llmProxy.port}`

const electron = join(root, 'node_modules/electron/dist/electron.exe')
const app = spawn(
  existsSync(electron) ? electron : join(root, 'node_modules/.bin/electron'),
  [`--inspect=${inspectPort}`, '.', `--remote-debugging-port=${debugPort}`],
  {
    cwd: root,
    env,
    stdio: 'ignore'
  }
)
let appExited = null
app.on('exit', (code, signal) => (appExited = { code, signal, at: Date.now() }))

const cleanup = () => {
  try {
    app.kill()
  } catch {
    // already gone
  }
  stt.close()
  llm.close()
  sttProxy.close()
  llmProxy.close()
}
const totalMinutes = REAL
  ? REAL * (opts.questionEvery / 60) + 3
  : opts.minutes + opts.idleSeconds / 60 + 5
setTimeout(
  () => {
    say('TIMEOUT')
    cleanup()
    process.exit(1)
  },
  totalMinutes * 60_000 + 120_000
).unref()
process.on('SIGINT', () => {
  cleanup()
  process.exit(130)
})

// --- run -------------------------------------------------------------------------------------
const samples = []
const heaps = [] // after a forced GC
const chaosResults = []
let failure = null
try {
  const main = await target(inspectPort, (t) => t.type === 'node')
  for (let i = 0; i < 80 && !(await main.evaluate('!!globalThis.__callpilotPerf')); i++)
    await sleep(250)
  const overlay = await target(
    debugPort,
    (t) => t.type === 'page' && t.url.includes('overlay.html')
  )
  await sleep(1500)
  await overlay.evaluate(`window.callpilot.invoke('window:openSettings')`)
  const settingsWin = await target(
    debugPort,
    (t) => t.type === 'page' && t.url.includes('settings.html')
  )
  await sleep(500)
  if (!REAL) {
    await settingsWin.evaluate(
      `window.callpilot.invoke('keys:set', { provider: 'anthropic', key: 'sk-ant-api03-' + 'x'.repeat(90) })`
    )
  }
  await settingsWin.evaluate(
    `window.callpilot.invoke('keys:set', { provider: 'deepgram', key: 'perfmock0123456789abcdef0123456789abcd' })`
  )
  const patch = {
    captureMic: false,
    autoAnswer: true,
    sttProvider: 'deepgram',
    transcriptionLanguage: 'en',
    ...(REAL ? realLlm : { llmProvider: 'anthropic', llmModel: '' })
  }
  await settingsWin.evaluate(`window.callpilot.invoke('settings:update', ${JSON.stringify(patch)})`)
  // Fire and forget: the window closes before it could answer.
  settingsWin
    .send('Runtime.evaluate', { expression: `window.callpilot.invoke('window:closeSelf')` })
    .catch(() => {})
  await sleep(300)
  settingsWin.close()
  await overlay.evaluate(PROBE)
  say(
    `CallPilot perf: ${REAL ? `real ${realLlm.llmProvider} latency, ${REAL} questions` : `${opts.minutes} min listening soak`}  (output: ${opts.out})`
  )

  const sample = async (phase) => {
    const s = await main.evaluate('globalThis.__callpilotPerf.sample()')
    const t = await overlay
      .evaluate(
        `window.callpilot.invoke('transcript:get').then(t => t.segments.filter(s => s.isFinal).length)`
      )
      .catch(() => null)
    const row = { phase, minute: 0, ...s, finals: t }
    samples.push(row)
    return row
  }
  const heapCheck = async (phase) => {
    await main.send('HeapProfiler.collectGarbage')
    await overlay.send('HeapProfiler.collectGarbage')
    const m = await main.evaluate('process.memoryUsage().heapUsed / 1048576')
    const o = (await overlay.send('Runtime.getHeapUsage')).result?.usedSize / 1048576
    heaps.push({ phase, at: Date.now(), mainMB: m, overlayMB: o })
  }
  const print = (r, startedAt) => {
    r.minute = (r.at - startedAt) / 60_000
    say(
      `[${r.phase.padEnd(9)} ${f1(r.minute).padStart(5)} min] CPU ${f1(r.cpuMachinePct).padStart(5)}% (${f1(r.cpuCorePct)}% of a core)  RAM ${f0(r.ramMB).padStart(4)} MB  heap ${f1(r.mainHeapMB)} MB  IPC in ${f1(r.ipcInPerSec)}/s out ${f1(r.ipcOutPerSec)}/s  streams in ${f1(r.streamInPerSec)}/s out ${f1(r.streamOutPerSec)}/s  finals ${r.finals ?? '-'}`
    )
  }
  const t0 = Date.now()

  if (!REAL) {
    // Idle: overlay open, not listening.
    await sample('prime')
    samples.length = 0
    await heapCheck('idle')
    for (let t = 0; t < opts.idleSeconds; t += opts.interval) {
      await sleep(opts.interval * 1000)
      print(await sample('idle'), t0)
    }
  }

  // Listening.
  await main.evaluate('globalThis.__callpilotPerf.setListening(true)')
  const listenStart = Date.now()
  nextQuestionAt = listenStart + Math.min(20, opts.questionEvery) * 1000
  await sleep(1000)
  await sample('prime')
  samples.pop()
  const chaosPlan =
    REAL || !opts.chaos
      ? []
      : [
          { at: listenStart + (opts.minutes / 3) * 60_000, kind: 'reset' },
          { at: listenStart + ((2 * opts.minutes) / 3) * 60_000, kind: 'blackhole' }
        ]
  let lastHeapCheck = Date.now()
  const endAt = REAL ? Infinity : listenStart + opts.minutes * 60_000
  while (Date.now() < endAt && !appExited) {
    if (REAL && questionIndex >= REAL && questionsSent.length >= REAL) {
      await sleep(15_000) // let the last answer arrive
      break
    }
    const chaos = chaosPlan.find((c) => !c.done && Date.now() >= c.at)
    if (chaos) {
      chaos.done = true
      chaosResults.push(await runChaos(chaos.kind, main, overlay))
      continue
    }
    await sleep(opts.interval * 1000)
    print(await sample('listening'), t0)
    if (Date.now() - lastHeapCheck >= 5 * 60_000) {
      await heapCheck('listening')
      lastHeapCheck = Date.now()
    }
  }
  if (!REAL) await heapCheck('listening')

  await main.evaluate('globalThis.__callpilotPerf.setListening(false)').catch(() => {})
  await sleep(1500)
  const probe = await overlay.evaluate('window.__perf')
  const gone = samples.at(-1)?.processesGone ?? []
  report(probe, gone)
  overlay.close()
  main.close()
} catch (error) {
  failure = error
  say('HARNESS ERROR:', error?.stack ?? String(error))
} finally {
  writeFileSync(join(opts.out, 'run.log'), logLines.join('\n') + '\n')
  cleanup()
  await sleep(1000)
  try {
    rmSync(userData, { recursive: true, force: true })
  } catch {
    // best effort
  }
  process.exit(failure ? 2 : (process.exitCode ?? 0))
}

// --- network chaos ---------------------------------------------------------------------------
async function runChaos(kind, main, overlay) {
  const finals = async () =>
    overlay.evaluate(
      `window.callpilot.invoke('transcript:get').then(t => t.segments.filter(s => s.isFinal).length)`
    )
  const before = { connections: stt.stats.connections, finals: await finals() }
  say(`--- network drop (${kind}) for ${opts.chaosSeconds} s ---`)
  sttProxy.drop(kind)
  llmProxy.drop(kind)
  const dropAt = Date.now()
  await sleep(opts.chaosSeconds * 1000)
  sttProxy.restore()
  llmProxy.restore()
  const restoredAt = Date.now()
  const duringFinals = await finals()
  let reconnectedAt = null
  let resumedAt = null
  const until = restoredAt + 90_000
  while (Date.now() < until && !(reconnectedAt && resumedAt)) {
    if (!reconnectedAt && stt.stats.connections > before.connections && stt.stats.open > 0)
      reconnectedAt = Date.now()
    if (!resumedAt && (await finals()) > duringFinals) resumedAt = Date.now()
    await sleep(250)
  }
  const s = await main.evaluate('globalThis.__callpilotPerf.sample()')
  const r = {
    kind,
    reconnectSeconds: reconnectedAt ? (reconnectedAt - restoredAt) / 1000 : null,
    resumeSeconds: resumedAt ? (resumedAt - restoredAt) / 1000 : null,
    alive: !appExited && s.processesGone.length === 0,
    droppedAt: dropAt
  }
  say(
    `    reconnected: ${r.reconnectSeconds === null ? 'NO' : `${f1(r.reconnectSeconds)} s after the network came back`}; transcript resumed: ${r.resumeSeconds === null ? 'NO' : `${f1(r.resumeSeconds)} s`}; app alive: ${r.alive}`
  )
  return r
}

// --- report ----------------------------------------------------------------------------------
function report(probe, gone) {
  const idle = samples.filter((s) => s.phase === 'idle')
  const listening = samples.filter((s) => s.phase === 'listening')
  // Skip the first 5 minutes (warm-up: caches, JIT, first answers) for the growth trend.
  const warm = listening.filter(
    (s) => s.at - listening[0]?.at >= Math.min(5, opts.minutes / 4) * 60_000
  )
  const perHour = (pts) => slope(pts) * 3_600_000
  const ramSlope = perHour(warm.map((s) => [s.at, s.ramMB]))
  const lh = heaps.filter((h) => h.phase === 'listening')
  const heapSlope = lh.length >= 3 ? perHour(lh.map((h) => [h.at, h.mainMB + h.overlayMB])) : NaN

  // Latency: match each question to the answer that started for it.
  const answers = Object.values(probe?.answers ?? {}).sort((a, b) => a.startedAt - b.startedAt)
  const norm = (t) =>
    (t ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, '')
      .trim()
  const used = new Set()
  const rows = []
  for (const q of questionsSent) {
    const a =
      answers.find(
        (x) => !used.has(x.id) && x.startedAt >= q.sentAt && norm(x.question) === norm(q.text)
      ) ??
      answers.find(
        (x) => !used.has(x.id) && x.startedAt >= q.sentAt && x.startedAt - q.sentAt < 10_000
      )
    const det = probe?.detected?.find(
      (d) => norm(d.question) === norm(q.text) && d.detectedAt >= q.sentAt - 50
    )
    if (a) used.add(a.id)
    rows.push({
      q: q.text,
      detect: det ? det.detectedAt - q.sentAt : NaN,
      start: a && det ? a.startedAt - det.detectedAt : NaN,
      ttft: a?.firstDeltaAt ? a.firstDeltaAt - a.startedAt : NaN,
      paint: a?.paintedAt ? a.paintedAt - a.firstDeltaAt : NaN,
      total: a?.paintedAt ? a.paintedAt - q.sentAt : NaN,
      state: a
        ? a.paintedAt
          ? 'ok'
          : (a.state ?? 'no token')
        : det
          ? 'not answered'
          : 'not detected',
      chaos: chaosResults.some(
        (c) =>
          q.sentAt >= c.droppedAt - 15_000 &&
          q.sentAt <= c.droppedAt + (opts.chaosSeconds + 20) * 1000
      )
    })
  }
  const measured = rows.filter((r) => Number.isFinite(r.total) && !r.chaos)
  const totals = measured.map((r) => r.total)
  const p50 = quantile(totals, 0.5)
  const p95 = quantile(totals, 0.95)
  const comp = (k) => [
    f0(
      quantile(
        measured.map((r) => r[k]),
        0.5
      )
    ),
    f0(
      quantile(
        measured.map((r) => r[k]),
        0.95
      )
    )
  ]

  const out = []
  const add = (s = '') => out.push(s)
  add(`# CallPilot performance run (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`)
  add()
  add(
    REAL
      ? `Real-provider latency: ${realLlm.llmProvider} ${realLlm.llmModel || '(default model)'}, ${REAL} questions, mock speech-to-text.`
      : `${opts.minutes} min listening soak after ${opts.idleSeconds} s idle; mock providers (answer first token after ${opts.llmTtftMs} ms); samples every ${opts.interval} s; ${samples[0]?.processes?.length ?? '?'} processes.`
  )
  add()
  if (!REAL) {
    add('## Resources')
    add()
    const cpuIdle = mean(idle.map((s) => s.cpuMachinePct))
    const cpuListen = mean(listening.map((s) => s.cpuMachinePct))
    const ramMax = Math.max(...samples.map((s) => s.ramMB))
    add(
      table(
        ['Metric', 'Value', 'Target', 'Result'],
        [
          [
            'CPU idle (avg, % of machine)',
            `${f1(cpuIdle)}% (${f1(mean(idle.map((s) => s.cpuCorePct)))}% of a core)`,
            `< ${TARGETS.idleCpu}%`,
            pass(cpuIdle < TARGETS.idleCpu)
          ],
          [
            'CPU listening (avg)',
            `${f1(cpuListen)}% (${f1(mean(listening.map((s) => s.cpuCorePct)))}% of a core)`,
            `< ${TARGETS.listeningCpu}%`,
            pass(cpuListen < TARGETS.listeningCpu)
          ],
          [
            'CPU listening (p95 sample)',
            `${f1(
              quantile(
                listening.map((s) => s.cpuMachinePct),
                0.95
              )
            )}%`,
            '',
            ''
          ],
          [
            'RAM (max, private, all processes)',
            `${f0(ramMax)} MB (working set ${f0(Math.max(...samples.map((s) => s.workingSetMB)))} MB)`,
            `< ${TARGETS.ramMB} MB`,
            pass(ramMax < TARGETS.ramMB)
          ],
          [
            'RAM trend (after warm-up)',
            `${f1(ramSlope)} MB/hour`,
            `< ${TARGETS.ramSlope} MB/hour`,
            pass(ramSlope < TARGETS.ramSlope)
          ],
          [
            'JS heap trend after GC (main + overlay)',
            `${f1(heapSlope)} MB/hour (${lh.map((h) => f1(h.mainMB + h.overlayMB)).join(' → ')} MB)`,
            `< ${TARGETS.heapSlope} MB/hour`,
            Number.isFinite(heapSlope) ? pass(heapSlope < TARGETS.heapSlope) : 'n/a'
          ],
          [
            'IPC rate listening (avg in / out)',
            `IPC ${f1(mean(listening.map((s) => s.ipcInPerSec)))} / ${f1(mean(listening.map((s) => s.ipcOutPerSec)))} per s; streams ${f1(mean(listening.map((s) => s.streamInPerSec)))} / ${f1(mean(listening.map((s) => s.streamOutPerSec)))} per s`,
            '',
            ''
          ],
          [
            'Crashed processes',
            gone.length ? gone.join('; ') : 'none',
            'none',
            pass(!gone.length && !appExited)
          ]
        ]
      )
    )
    add()
    const last = samples.at(-1)
    if (last) {
      add(
        'Processes at the end: ' +
          last.processes
            .map((p) => `${p.type}${p.name ? ` (${p.name})` : ''} ${f0(p.ramMB)} MB`)
            .join(', ')
      )
      add()
    }
  }

  add('## Latency: end of question → first answer token on screen')
  add()
  add(
    `Measured from the moment speech-to-text delivers the question's final text. Includes the ${'800'} ms silence wait (they may still be talking), the prompt, ${REAL ? 'the real provider' : 'the mock provider'} and the render.`
  )
  add()
  add(
    table(
      ['', 'p50 ms', 'p95 ms'],
      [
        ['final text → question detected', ...comp('detect')],
        ['detected → answer started', ...comp('start')],
        ['answer started → first token (provider)', ...comp('ttft')],
        ['first token → painted', ...comp('paint')],
        ['**total**', f0(p50), f0(p95)]
      ]
    )
  )
  add()
  add(
    `${measured.length} of ${rows.length} questions measured${
      rows.length - measured.length
        ? ` (${rows.filter((r) => r.chaos).length} near a network drop excluded; others: ${
            rows
              .filter((r) => !r.chaos && !Number.isFinite(r.total))
              .map((r) => r.state)
              .join(', ') || 'none'
          })`
        : ''
    }.`
  )
  if (REAL)
    add(
      `Targets with real providers: p50 < ${TARGETS.p50} ms ${pass(p50 < TARGETS.p50)}, p95 < ${TARGETS.p95} ms ${pass(p95 < TARGETS.p95)}.`
    )
  else
    add(
      `The mock answers instantly, so this is CallPilot's own share; run \`npm run perf -- --real 20\` for the targets (p50 < ${TARGETS.p50} ms, p95 < ${TARGETS.p95} ms) with your provider.`
    )
  add()
  if (chaosResults.length) {
    add('## Network drop')
    add()
    add(
      table(
        ['Drop', 'STT reconnected after', 'Transcript resumed after', 'App alive', 'Result'],
        chaosResults.map((c) => [
          `${c.kind}, ${opts.chaosSeconds} s`,
          c.reconnectSeconds === null ? 'no' : `${f1(c.reconnectSeconds)} s`,
          c.resumeSeconds === null ? 'no' : `${f1(c.resumeSeconds)} s`,
          c.alive ? 'yes' : 'NO',
          pass(c.reconnectSeconds !== null && c.resumeSeconds !== null && c.alive)
        ])
      )
    )
    add()
    add(
      'reset: connections cut, new ones refused. blackhole: nothing answers and nothing is closed; connections that were open stay dead afterwards (like switching Wi-Fi).'
    )
    add()
  }
  add(
    `Mock speech-to-text: ${stt.stats.connections} connections, ${stt.stats.finals} finals, ${stt.stats.partials} partials. Mock AI: ${llm.stats.requests} requests, ${llm.stats.aborted} cancelled.`
  )

  const md = out.join('\n') + '\n'
  writeFileSync(join(opts.out, 'summary.md'), md)
  const cols = [
    'phase',
    'at',
    'minute',
    'cpuMachinePct',
    'cpuCorePct',
    'ramMB',
    'workingSetMB',
    'mainHeapMB',
    'ipcInPerSec',
    'ipcOutPerSec',
    'streamInPerSec',
    'streamOutPerSec',
    'finals'
  ]
  writeFileSync(
    join(opts.out, 'samples.csv'),
    [cols.join(','), ...samples.map((s) => cols.map((c) => s[c] ?? '').join(','))].join('\n') + '\n'
  )
  writeFileSync(
    join(opts.out, 'heap.csv'),
    [
      'phase,at,mainMB,overlayMB',
      ...heaps.map((h) => [h.phase, h.at, f1(h.mainMB), f1(h.overlayMB)].join(','))
    ].join('\n') + '\n'
  )
  writeFileSync(
    join(opts.out, 'latency.csv'),
    [
      'question,detect_ms,start_ms,ttft_ms,paint_ms,total_ms,state,near_network_drop',
      ...rows.map((r) =>
        [JSON.stringify(r.q), r.detect, r.start, r.ttft, r.paint, r.total, r.state, r.chaos].join(
          ','
        )
      )
    ].join('\n') + '\n'
  )
  say('')
  say(md)
  const failed = /FAIL/.test(md)
  if (failed) process.exitCode = 1
}
