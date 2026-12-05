/**
 * The phone link's HTTPS + WebSocket server (src/shared/phone.ts). Serves the mobile page and
 * one WebSocket (/ws); everything else is 404. Checks on every request and upgrade:
 *
 * - The remote address is on the LAN (`allowRemote`), and the Host header is one of ours
 *   (no DNS rebinding); the WebSocket's Origin is this same page.
 * - A socket must say hello within 5 s with the one-time pairing token (exchanged for a device
 *   key) or a device key it was given. Only SHA-256 hashes of both are kept, compared in
 *   constant time. Up to 3 devices; actions are rate-limited per socket.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  MAX_PHONE_DEVICES,
  PAIRING_TOKEN_MS,
  parsePhoneMessage,
  PHONE_ACTION_INTERVAL_MS,
  PHONE_HELLO_MS,
  PHONE_MAX_MESSAGE_BYTES,
  type PhoneAction,
  type PhoneServerMessage,
  type PhoneState
} from '@shared/phone'

export interface PhonePage {
  html: string
  js: string
  css: string
}

export interface PhoneServerOptions {
  tls: { key: string; cert: string }
  /** Host names the page may be reached by (LAN addresses, localhost). */
  hosts(): readonly string[]
  allowRemote(address: string | undefined): boolean
  page: PhonePage
  state(): PhoneState
  /** Runs a button; resolves to an error message for the phone, or null. */
  onAction(action: PhoneAction, id: string | undefined): string | null
  onDevicesChanged(count: number): void
  log?: { info(m: string): void; warn(m: string): void } | undefined
  now?: () => number
}

interface Client {
  socket: WebSocket
  /** Hash of its device key once it said hello. */
  device: string | null
  lastSent: string
  lastActionAt: number
}

const hash = (secret: string) => createHash('sha256').update(secret).digest()
const newSecret = () => randomBytes(24).toString('base64url')

function sameHash(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
}

export class PhoneServer {
  private server: Server | null = null
  private wss: WebSocketServer | null = null
  private port = 0
  private token: { hash: Buffer; expiresAt: number } | null = null
  private devices = new Map<string, Buffer>()
  private clients = new Set<Client>()
  private lastDeviceCount = 0

  constructor(private readonly options: PhoneServerOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  get running(): boolean {
    return this.server !== null
  }

  get listeningPort(): number {
    return this.port
  }

  /** Starts on a random port (all interfaces; non-LAN peers are refused). */
  async start(): Promise<number> {
    if (this.server) return this.port
    const server = createServer(
      { key: this.options.tls.key, cert: this.options.tls.cert },
      (req, res) => this.handleHttp(req, res)
    )
    const wss = new WebSocketServer({ noServer: true, maxPayload: PHONE_MAX_MESSAGE_BYTES })
    server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head))
    server.on('tlsClientError', () => {}) // the phone rejecting our certificate at first
    server.headersTimeout = 10_000
    server.requestTimeout = 15_000
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '0.0.0.0', () => resolve())
    })
    const address = server.address()
    this.port = typeof address === 'object' && address ? address.port : 0
    this.server = server
    this.wss = wss
    this.options.log?.info(`Phone link listening on port ${this.port}`)
    return this.port
  }

  async stop(): Promise<void> {
    this.revokeAll()
    const server = this.server
    this.server = null
    this.wss?.close()
    this.wss = null
    this.port = 0
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    this.options.log?.info('Phone link stopped')
  }

  /** A new one-time pairing token (an older unused one stops working). */
  issueToken(): { token: string; expiresAt: number } {
    const token = newSecret()
    const expiresAt = this.now() + PAIRING_TOKEN_MS
    this.token = { hash: hash(token), expiresAt }
    return { token, expiresAt }
  }

  /** The QR code was closed: the unused token stops working. */
  cancelToken(): void {
    this.token = null
  }

  /** Devices paired (connected or not) since the last revoke. */
  get pairedCount(): number {
    return this.devices.size
  }

  /** Whether an unused, unexpired pairing token exists. */
  get pairingOpen(): boolean {
    if (this.token && this.token.expiresAt <= this.now()) this.token = null
    return this.token !== null
  }

  /** The session ended (or Disconnect): the token and every device key stop working. */
  revokeAll(): void {
    this.token = null
    this.devices.clear()
    for (const client of this.clients) {
      this.send(client, { type: 'denied', reason: 'The session ended. Pair again from CallPilot.' })
      client.socket.close(4001, 'revoked')
    }
    this.clients.clear()
    this.reportDevices()
  }

  get deviceCount(): number {
    const connected = new Set<string>()
    for (const c of this.clients) if (c.device) connected.add(c.device)
    return connected.size
  }

  /** Sends the current state to each paired phone that hasn't got it yet. */
  pushState(): void {
    let json: string | null = null
    for (const client of this.clients) {
      if (!client.device) continue
      json ??= JSON.stringify({
        type: 'state',
        state: this.options.state()
      } satisfies PhoneServerMessage)
      if (json === client.lastSent) continue
      client.lastSent = json
      client.socket.send(json)
    }
  }

  // --- HTTP ---

  private hostAllowed(req: IncomingMessage): boolean {
    const host = req.headers.host
    if (!host) return false
    return this.options.hosts().some((h) => host === `${h}:${this.port}`)
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    if (!this.options.allowRemote(req.socket.remoteAddress) || !this.hostAllowed(req)) {
      res.writeHead(403, SECURITY_HEADERS).end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD' }).end()
      return
    }
    const path = (req.url ?? '/').split(/[?#]/)[0]
    const { page } = this.options
    const files: Record<string, [string, string]> = {
      '/': [page.html, 'text/html; charset=utf-8'],
      '/app.js': [page.js, 'text/javascript; charset=utf-8'],
      '/app.css': [page.css, 'text/css; charset=utf-8']
    }
    const file = path ? files[path] : undefined
    if (!file) {
      res.writeHead(404, SECURITY_HEADERS).end()
      return
    }
    const host = req.headers.host!
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': file[1],
      'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss://${host}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
    })
    res.end(req.method === 'HEAD' ? undefined : file[0])
  }

  // --- WebSocket ---

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (req.url ?? '').split('?')[0]
    const ok =
      path === '/ws' &&
      this.options.allowRemote(req.socket.remoteAddress) &&
      this.hostAllowed(req) &&
      req.headers.origin === `https://${req.headers.host}`
    if (!ok || !this.wss) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws))
  }

  private accept(socket: WebSocket): void {
    const client: Client = { socket, device: null, lastSent: '', lastActionAt: 0 }
    this.clients.add(client)
    const helloTimer = setTimeout(() => {
      if (!client.device) socket.close(4000, 'no hello')
    }, PHONE_HELLO_MS)
    socket.on('message', (data, isBinary) => {
      if (isBinary) return
      const message = parsePhoneMessage(data.toString())
      if (!message) return
      if (message.type === 'hello') {
        if (client.device) return
        const device = this.authenticate(message)
        if (!device) {
          this.send(client, {
            type: 'denied',
            reason:
              'This link has expired or was already used. Open ⋮ › Pair phone in CallPilot and scan the new code.'
          })
          socket.close(4001, 'denied')
          return
        }
        clearTimeout(helloTimer)
        client.device = device.hash
        if (device.secret) this.send(client, { type: 'welcome', device: device.secret })
        this.reportDevices()
        this.pushState()
        return
      }
      if (!client.device) return
      const now = this.now()
      if (now - client.lastActionAt < PHONE_ACTION_INTERVAL_MS) return
      client.lastActionAt = now
      const error = this.options.onAction(message.action, message.id)
      if (error) this.send(client, { type: 'notice', text: error, tone: 'error' })
    })
    socket.on('close', () => {
      clearTimeout(helloTimer)
      this.clients.delete(client)
      this.reportDevices()
    })
    socket.on('error', () => socket.terminate())
  }

  /** The device (hash) for a hello, and a new device key when it paired with the token. */
  private authenticate(
    hello: { token: string } | { device: string }
  ): { hash: string; secret: string | null } | null {
    if ('device' in hello) {
      const h = hash(hello.device)
      for (const [id, stored] of this.devices)
        if (sameHash(h, stored)) return { hash: id, secret: null }
      return null
    }
    if (!this.pairingOpen || !this.token || !sameHash(hash(hello.token), this.token.hash))
      return null
    if (this.devices.size >= MAX_PHONE_DEVICES) return null
    this.token = null // one use
    const secret = newSecret()
    const id = randomBytes(8).toString('hex')
    this.devices.set(id, hash(secret))
    this.options.log?.info('Phone paired')
    return { hash: id, secret }
  }

  private send(client: Client, message: PhoneServerMessage): void {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(message))
  }

  private reportDevices(): void {
    const count = this.deviceCount
    if (count === this.lastDeviceCount) return
    this.lastDeviceCount = count
    this.options.onDevicesChanged(count)
  }
}
