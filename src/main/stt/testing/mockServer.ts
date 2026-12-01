/**
 * Test helper: a local WebSocket server that plays a speech-to-text provider (used by the
 * provider and session tests). Not part of the app.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws'

export interface Conn {
  ws: ServerSocket
  url: URL
  headers: IncomingHttpHeaders
  texts: string[]
  binary: Buffer[]
  json: () => Record<string, unknown>[]
}

export class MockServer {
  private server!: Server
  private wss!: WebSocketServer
  conns: Conn[] = []
  rejectWith: number | null = null
  onMessage: (conn: Conn, text: string) => void = () => {}
  onConnect: (conn: Conn) => void = () => {}

  async start(): Promise<void> {
    this.server = createServer()
    this.wss = new WebSocketServer({
      server: this.server,
      verifyClient: (_info, done) => (this.rejectWith ? done(false, this.rejectWith) : done(true))
    })
    this.wss.on('connection', (ws, req) => {
      const conn: Conn = {
        ws,
        url: new URL(req.url ?? '/', 'ws://localhost'),
        headers: req.headers,
        texts: [],
        binary: [],
        json: () =>
          conn.texts.flatMap((t) => {
            try {
              return [JSON.parse(t) as Record<string, unknown>]
            } catch {
              return []
            }
          })
      }
      this.conns.push(conn)
      ws.on('message', (data, isBinary) => {
        if (isBinary) conn.binary.push(data as Buffer)
        else {
          const text = data.toString()
          conn.texts.push(text)
          this.onMessage(conn, text)
        }
      })
      this.onConnect(conn)
    })
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
  }

  url(path: string): string {
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}${path}`
  }

  async stop(): Promise<void> {
    for (const client of this.wss.clients) client.terminate()
    await new Promise((resolve) => this.wss.close(resolve))
    await new Promise((resolve) => this.server.close(resolve))
  }
}

export const send = (conn: Conn, data: object) => conn.ws.send(JSON.stringify(data))

export async function until(check: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 10))
  }
}
