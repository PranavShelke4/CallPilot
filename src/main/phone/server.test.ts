import { request } from 'node:https'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import type { PhoneServerMessage, PhoneState } from '@shared/phone'
import { createSelfSignedCert, type TlsIdentity } from './cert'
import { PhoneServer } from './server'

const STATE: PhoneState = {
  listening: true,
  them: { text: 'How would you design a rate limiter?', speaking: false },
  question: 'How would you design a rate limiter?',
  answer: null
}

let tls: TlsIdentity
beforeAll(() => {
  tls = createSelfSignedCert(['127.0.0.1'])
})

let server: PhoneServer | null = null
afterEach(async () => {
  await server?.stop()
  server = null
})

function start(overrides: Partial<ConstructorParameters<typeof PhoneServer>[0]> = {}) {
  const onAction = vi.fn(() => null as string | null)
  const onDevicesChanged = vi.fn()
  server = new PhoneServer({
    tls,
    hosts: () => ['localhost'],
    allowRemote: () => true,
    page: { html: '<p>page</p>', js: 'js', css: 'css' },
    state: () => STATE,
    onAction,
    onDevicesChanged,
    ...overrides
  })
  return { server, onAction, onDevicesChanged }
}

function get(port: number, path: string, host = `localhost:${port}`) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, path, ca: tls.cert, servername: 'localhost', headers: { host } },
        (res) => {
          let body = ''
          res.on('data', (c: Buffer) => (body += c.toString()))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
        }
      )
      req.on('error', reject)
      req.end()
    }
  )
}

/** A phone: connects, collects messages, resolves `closed` with the close code. */
function phone(port: number, origin = `https://localhost:${port}`) {
  const ws = new WebSocket(`wss://localhost:${port}/ws`, { ca: tls.cert, origin })
  const messages: PhoneServerMessage[] = []
  let notify: () => void = () => {}
  ws.on('message', (d) => {
    messages.push(JSON.parse(d.toString()) as PhoneServerMessage)
    notify()
  })
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)))
  const next = (type: PhoneServerMessage['type']) =>
    new Promise<PhoneServerMessage>((resolve) => {
      const check = () => {
        const found = messages.find((m) => m.type === type)
        if (found) resolve(found)
      }
      notify = check
      check()
    })
  const send = (m: unknown) => ws.send(JSON.stringify(m))
  return { ws, messages, opened, closed, next, send }
}

describe('PhoneServer HTTP', () => {
  it('serves the page with a strict CSP; refuses other hosts, non-LAN peers and other paths', async () => {
    const { server } = start()
    const port = await server.start()
    const page = await get(port, '/')
    expect(page.status).toBe(200)
    expect(page.body).toBe('<p>page</p>')
    expect(page.headers['content-security-policy']).toContain("default-src 'none'")
    expect(page.headers['content-security-policy']).toContain(
      `connect-src 'self' wss://localhost:${port}`
    )
    expect(page.headers['cache-control']).toBe('no-store')
    expect((await get(port, '/app.js')).body).toBe('js')
    expect((await get(port, '/secret')).status).toBe(404)
    // DNS rebinding: another host name pointing at us.
    expect((await get(port, '/', `evil.example:${port}`)).status).toBe(403)
  })

  it('refuses peers that are not on the LAN', async () => {
    const { server } = start({ allowRemote: () => false })
    const port = await server.start()
    expect((await get(port, '/')).status).toBe(403)
  })
})

describe('PhoneServer pairing', () => {
  it('a one-time token pairs once, gives a device key for reconnects, and actions run', async () => {
    const { server, onAction, onDevicesChanged } = start()
    const port = await server.start()
    const { token } = server.issueToken()
    expect(server.pairingOpen).toBe(true)

    const a = phone(port)
    await a.opened
    a.send({ type: 'hello', token })
    const welcome = await a.next('welcome')
    expect(await a.next('state')).toEqual({ type: 'state', state: STATE })
    expect(server.pairingOpen).toBe(false)
    expect(server.deviceCount).toBe(1)
    expect(onDevicesChanged).toHaveBeenLastCalledWith(1)

    // The same token again: refused.
    const b = phone(port)
    await b.opened
    b.send({ type: 'hello', token })
    expect(await b.next('denied')).toMatchObject({ type: 'denied' })
    expect(await b.closed).toBe(4001)

    // The device key works (a reconnect), without a new welcome.
    const device = (welcome as { device: string }).device
    const c = phone(port)
    await c.opened
    c.send({ type: 'hello', device })
    await c.next('state')
    expect(c.messages.some((m) => m.type === 'welcome')).toBe(false)
    expect(server.deviceCount).toBe(1) // the same device

    // Actions: run, rate-limited; an error comes back as a notice.
    a.send({ type: 'action', action: 'answer' })
    a.send({ type: 'action', action: 'deeper', id: 'x' })
    await vi.waitFor(() => expect(onAction).toHaveBeenCalledTimes(1))
    expect(onAction).toHaveBeenCalledWith('answer', undefined)
    onAction.mockReturnValueOnce('Not now')
    await new Promise((r) => setTimeout(r, 650))
    a.send({ type: 'action', action: 'shorter', id: 'abc' })
    expect(await a.next('notice')).toEqual({ type: 'notice', text: 'Not now', tone: 'error' })

    // Session ended: everyone is disconnected and the device key stops working.
    server.revokeAll()
    expect(await a.closed).toBe(4001)
    expect(await c.closed).toBe(4001)
    expect(onDevicesChanged).toHaveBeenLastCalledWith(0)
    const d = phone(port)
    await d.opened
    d.send({ type: 'hello', device })
    expect(await d.closed).toBe(4001)
    expect(server.pairedCount).toBe(0)
  })

  it('ignores actions before hello, and refuses a WebSocket from another origin', async () => {
    const { server, onAction } = start()
    const port = await server.start()
    const p = phone(port)
    await p.opened
    p.send({ type: 'action', action: 'answer' })
    await new Promise((r) => setTimeout(r, 100))
    expect(onAction).not.toHaveBeenCalled()
    p.ws.close()

    const evil = phone(port, 'https://evil.example')
    await expect(evil.opened).rejects.toThrow(/403/)
  })

  it('an expired or cancelled token is refused', async () => {
    let now = 1_000_000
    const { server } = start({ now: () => now })
    const port = await server.start()
    const { token } = server.issueToken()
    now += 11 * 60 * 1000
    expect(server.pairingOpen).toBe(false)
    const p = phone(port)
    await p.opened
    p.send({ type: 'hello', token })
    expect(await p.closed).toBe(4001)

    const second = server.issueToken()
    server.cancelToken()
    const q = phone(port)
    await q.opened
    q.send({ type: 'hello', token: second.token })
    expect(await q.closed).toBe(4001)
  })
})
