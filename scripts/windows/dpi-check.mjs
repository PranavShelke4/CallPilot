// Overlay geometry at 100/125/150/175/200% display scaling: `npm run check:dpi`.
//
// For each scale the built app starts with Chromium's --force-device-scale-factor and its own
// data folder (your settings and shortcuts aren't touched, and CALLPILOT_PERF=1 keeps it off
// the global shortcuts, so no keys are pressed). The overlay is driven through the dev-only
// hooks in src/main/perf.ts and checked for:
//   - default size 760x560 DIP, top-centre, 24 DIP below the top of the work area
//   - no size or position drift after 10 move pairs, the 2 s always-on-top re-asserts,
//     3 collapse/expand cycles, 2 pop-out cycles, the width presets, and a relaunch
//   - collapse shows only the top bar (64 DIP); pop-out is 70% of the work area height
//   - Snap under webcam: top-centre of the camera's display
//
// --force-device-scale-factor exercises the same DIP <-> pixel rounding as Windows display
// scaling, but not WM_DPICHANGED when a window moves between monitors with different scales.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const scales = (process.argv[2] ?? '1,1.25,1.5,1.75,2').split(',').map(Number)
const electron = join(root, 'node_modules/electron/dist/electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (!existsSync(join(root, 'out/main/index.js'))) {
  console.error('Run "npm run build" first.')
  process.exit(1)
}

const freePort = () =>
  new Promise((r) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => r(port))
    })
  })

async function launch(scale, userData) {
  const port = await freePort()
  const app = spawn(electron, [`--inspect=${port}`, '.', `--force-device-scale-factor=${scale}`], {
    cwd: root,
    env: { ...process.env, CALLPILOT_USER_DATA: userData, CALLPILOT_PERF: '1' },
    stdio: 'ignore'
  })
  let target
  for (let i = 0; i < 80 && !target; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(
        (t) => t.type === 'node'
      )
    } catch {
      // not up yet
    }
    if (!target) await sleep(250)
  }
  if (!target) throw new Error(`App did not start at scale ${scale}`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data)
    pending.get(d.id)?.(d)
    pending.delete(d.id)
  })
  const evaluate = (expression) =>
    new Promise((r) => {
      const n = ++id
      pending.set(n, (d) => r(d.result?.result?.value))
      ws.send(
        JSON.stringify({
          id: n,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: true }
        })
      )
    })
  const hook = (call) => evaluate(`Promise.resolve(globalThis.__callpilotPerf?.overlay.${call})`)
  for (let i = 0; i < 60 && !(await hook('bounds()')); i++) await sleep(250)
  await sleep(1000) // ready-to-show and the initial setBounds
  return {
    hook,
    close: async () => {
      // A normal quit saves the bounds, like the user closing the app.
      await evaluate('globalThis.__callpilotPerf.quit()')
      ws.close()
      await new Promise((r) => {
        app.on('exit', r)
        setTimeout(() => {
          app.kill()
          r()
        }, 8000)
      })
    }
  }
}

const same = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
const fmt = (r) => `${r.width}x${r.height}@${r.x},${r.y}`
const near = (a, b, tol = 2) => Math.abs(a - b) <= tol

const rows = []
for (const scale of scales) {
  const userData = mkdtempSync(join(tmpdir(), 'callpilot-dpi-'))
  const fail = []
  try {
    let app = await launch(scale, userData)
    const first = await app.hook('bounds()')
    const { dip, px, workArea } = first
    if (dip.width !== 760 || dip.height !== 560)
      fail.push(`default size ${dip.width}x${dip.height} DIP`)
    if (!near(px.width, Math.round(760 * scale)) || !near(px.height, Math.round(560 * scale))) {
      fail.push(
        `pixels ${px.width}x${px.height}, expected ${Math.round(760 * scale)}x${Math.round(560 * scale)}`
      )
    }
    if (!near(dip.x + dip.width / 2, workArea.x + workArea.width / 2)) fail.push('not centred')
    if (!near(dip.y - workArea.y, 24)) fail.push(`top margin ${dip.y - workArea.y}`)

    for (let i = 0; i < 10; i++) {
      await app.hook('moveBy(40, 0)')
      await app.hook('moveBy(-40, 0)')
    }
    await sleep(300)
    const moved = await app.hook('bounds()')
    if (!same(moved.dip, dip)) fail.push(`after moves ${fmt(moved.dip)}`)
    if (!same(moved.px, px)) fail.push(`pixels after moves ${fmt(moved.px)}`)

    await sleep(4500) // two always-on-top re-asserts
    const idle = await app.hook('bounds()')
    if (!same(idle.dip, dip) || !same(idle.px, px)) fail.push(`while idle ${fmt(idle.dip)}`)

    let collapsedH = 0
    for (let i = 0; i < 3; i++) {
      await app.hook('collapse(true)')
      collapsedH = (await app.hook('bounds()')).dip.height
      await app.hook('collapse(false)')
    }
    const expanded = await app.hook('bounds()')
    if (collapsedH !== 64) fail.push(`collapsed height ${collapsedH}`)
    if (!same(expanded.dip, dip) || !same(expanded.px, px))
      fail.push(`after collapse cycles ${fmt(expanded.dip)}`)

    let tallH = 0
    for (let i = 0; i < 2; i++) {
      await app.hook('tall(true)')
      tallH = (await app.hook('bounds()')).dip.height
      await app.hook('tall(false)')
    }
    if (!near(tallH, Math.round(workArea.height * 0.7))) fail.push(`pop-out height ${tallH}`)
    const afterTall = await app.hook('bounds()')
    if (!same(afterTall.dip, dip) || !same(afterTall.px, px))
      fail.push(`after pop-out ${fmt(afterTall.dip)}`)

    const widths = []
    for (const w of [560, 960, 760]) {
      await app.hook(`width(${w})`)
      widths.push((await app.hook('bounds()')).dip.width)
    }
    if (widths.join() !== [560, Math.min(960, workArea.width), 760].join())
      fail.push(`widths ${widths.join('/')}`)
    const afterWidths = await app.hook('bounds()')
    if (afterWidths.dip.height !== 560 || !near(afterWidths.dip.x + 380, dip.x + 380)) {
      fail.push(`after width presets ${fmt(afterWidths.dip)}`)
    }

    await app.hook('snapUnderWebcam()')
    const snapped = await app.hook('bounds()')
    if (
      !near(snapped.dip.y, snapped.workArea.y) ||
      !near(snapped.dip.x + snapped.dip.width / 2, snapped.workArea.x + snapped.workArea.width / 2)
    ) {
      fail.push(`snap ${fmt(snapped.dip)}`)
    }
    const beforeQuit = snapped.dip

    await app.close()
    app = await launch(scale, userData)
    const relaunched = await app.hook('bounds()')
    if (relaunched.dip.width !== beforeQuit.width || relaunched.dip.height !== beforeQuit.height) {
      fail.push(`size after relaunch ${fmt(relaunched.dip)}`)
    }
    await app.close()

    rows.push({
      scale: `${scale * 100}%`,
      pixels: `${px.width}x${px.height}`,
      collapsed: collapsedH,
      popOut: tallH,
      result: fail.length ? `FAIL: ${fail.join('; ')}` : 'PASS'
    })
  } catch (error) {
    rows.push({ scale: `${scale * 100}%`, result: `ERROR: ${error.message}` })
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
}
console.table(rows)
process.exit(rows.every((r) => r.result === 'PASS') ? 0 : 1)
