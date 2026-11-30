// Local stand-ins for the providers, used by scripts/perf/run.mjs:
//   - a Deepgram-compatible speech-to-text WebSocket server that turns the audio it receives
//     into a scripted conversation (partials, finals, and a question on a timer)
//   - an Anthropic-compatible /v1/messages server that streams answers token by token
//   - a TCP proxy in front of both that can drop the network ("chaos")
import { createServer as createHttpServer } from 'node:http'
import { createServer as createTcpServer, connect } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const STATEMENTS = [
  'So we have been looking at the quarterly numbers for the platform team',
  'The migration to the new database finished last week without any downtime',
  'Our customers mostly use the mobile app during the morning commute',
  'We hired two more engineers for the payments squad this month',
  'The design review is scheduled for Thursday afternoon with the whole group',
  'Latency on the search endpoint went down after the caching change',
  'Marketing wants a launch announcement ready by the end of the month',
  'We still need to decide on the pricing for the enterprise tier'
]
const SUBJECTS = [
  'a rate limiter',
  'a URL shortener',
  'a chat system',
  'a news feed',
  'a payment flow',
  'an analytics pipeline',
  'a notification service',
  'a file sync tool',
  'a search index',
  'a job scheduler',
  'a leaderboard',
  'a ride matching service',
  'a video upload flow',
  'a recommendation engine',
  'an inventory system',
  'a booking calendar'
]
const ASKS = [
  (s) => `How would you design ${s} for millions of users?`,
  (s) => `What would you monitor first if ${s} started failing in production?`,
  (s) => `Can you walk me through how you tested ${s} in your last role?`,
  (s) => `Why would you pick a relational database for ${s}?`,
  (s) => `What trade-offs did you make when you scaled ${s}?`
]

/** Distinct questions (the detector drops near-duplicates asked close together). */
export function questionAt(i) {
  const subject = SUBJECTS[i % SUBJECTS.length]
  const ask = ASKS[Math.floor(i / SUBJECTS.length) % ASKS.length]
  return ask(subject)
}

/**
 * Deepgram-like streaming speech-to-text. Every ~1 s of received audio sends a partial, every
 * ~4 s a final sentence. When `askNow()` returns a question, the next final is that question
 * and the "speaker" then stays quiet for 4 s (so the app's silence wait can fire).
 */
export function startMockStt({ root, askNow, onQuestionSent }) {
  const { WebSocketServer } = createRequire(join(root, 'package.json'))('ws')
  const server = createHttpServer()
  const wss = new WebSocketServer({ server })
  const stats = { connections: 0, open: 0, finals: 0, partials: 0, lastFinalAt: 0 }
  let statement = 0

  wss.on('connection', (socket) => {
    stats.connections++
    stats.open++
    let seconds = 0 // stream seconds received on this connection
    let sentenceStart = 0
    let nextPartial = 1
    let quietUntil = 0
    let pending = null // the question being "spoken" right now
    const send = (msg) => socket.readyState === 1 && socket.send(JSON.stringify(msg))
    const result = (text, isFinal, start, end) =>
      send({
        type: 'Results',
        start,
        duration: Math.max(0.1, end - start),
        is_final: isFinal,
        speech_final: isFinal,
        channel: { alternatives: [{ transcript: text, confidence: 0.95 }] }
      })
    const words = (text, fraction) => {
      const all = text.split(' ')
      return all.slice(0, Math.max(1, Math.round(all.length * fraction))).join(' ')
    }

    socket.on('message', (data, isBinary) => {
      if (!isBinary) {
        const text = data.toString()
        if (text.includes('CloseStream')) socket.close(1000)
        return
      }
      seconds += data.length / 32000
      if (Date.now() < quietUntil) {
        sentenceStart = seconds
        nextPartial = seconds + 1
        return
      }
      if (!pending) {
        const question = askNow()
        pending = question ?? STATEMENTS[statement++ % STATEMENTS.length]
        pending = { text: pending, question: !!question }
      }
      const length = seconds - sentenceStart
      if (length >= 4) {
        result(pending.text, true, sentenceStart, seconds)
        stats.finals++
        stats.lastFinalAt = Date.now()
        if (pending.question) {
          onQuestionSent(pending.text, Date.now())
          quietUntil = Date.now() + 4000
        }
        pending = null
        sentenceStart = seconds
        nextPartial = seconds + 1
      } else if (seconds >= nextPartial) {
        result(words(pending.text, length / 4), false, sentenceStart, seconds)
        stats.partials++
        nextPartial = seconds + 1
      }
    })
    socket.on('close', () => stats.open--)
    socket.on('error', () => {})
  })

  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        stats,
        close: () => {
          for (const c of wss.clients) c.terminate()
          wss.close()
          server.close()
        }
      })
    )
  )
}

/**
 * Anthropic-like /v1/messages (streaming). The question check (stage 2) gets a JSON "not a
 * question"; everything else streams `tokens` small deltas, the first after `ttftMs`.
 */
export function startMockLlm({ ttftMs = 0, tokens = 80, tokenMs = 15 } = {}) {
  const stats = { requests: 0, answers: 0, aborted: 0 }
  const server = createHttpServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', async () => {
      stats.requests++
      let parsed = {}
      try {
        parsed = JSON.parse(body || '{}')
      } catch {
        // not JSON: treat as an empty request
      }
      const system = JSON.stringify(parsed.system ?? '')
      const stage2 = system.includes('You check one utterance')
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      let closed = false
      res.on('close', () => {
        if (!res.writableEnded) {
          closed = true
          stats.aborted++
        }
      })
      const send = (event, data) =>
        !closed && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      send('message_start', {
        type: 'message_start',
        message: {
          id: `msg_${stats.requests}`,
          type: 'message',
          role: 'assistant',
          model: parsed.model ?? 'mock',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1500, output_tokens: 1 }
        }
      })
      send('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' }
      })
      const delta = (text) =>
        send('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text }
        })
      if (stage2) {
        delta('{"isQuestion": false, "cleanedQuestion": ""}')
      } else {
        stats.answers++
        if (ttftMs) await sleep(ttftMs)
        delta('**[CallPilot performance test: fake answer, not from a real AI]**\n')
        for (let i = 0; i < tokens && !closed; i++) {
          delta(i % 12 === 0 ? `\n- Point ${i / 12 + 1}: ` : `word${i} `)
          if (tokenMs) await sleep(tokenMs)
        }
      }
      send('content_block_stop', { type: 'content_block_stop', index: 0 })
      send('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: stage2 ? 12 : tokens }
      })
      send('message_stop', { type: 'message_stop' })
      if (!closed) res.end()
    })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ port: server.address().port, stats, close: () => server.close() })
    )
  )
}

/**
 * TCP proxy to `targetPort` with a switchable network drop:
 *   'reset'     every connection is cut and new ones are refused (cable pulled, Wi-Fi off)
 *   'blackhole' nothing gets through and nothing is closed; connections that were open stay
 *               dead afterwards too (a Wi-Fi switch / new IP: the old TCP paths never answer)
 */
export function startChaosProxy(targetPort) {
  const conns = new Set()
  let mode = 'up'
  const server = createTcpServer((client) => {
    const conn = { client, upstream: null, dead: false }
    if (mode === 'reset') {
      client.destroy()
      return
    }
    conns.add(conn)
    const cleanup = () => {
      conns.delete(conn)
      client.destroy()
      conn.upstream?.destroy()
    }
    client.on('error', cleanup)
    client.on('close', cleanup)
    if (mode === 'blackhole') {
      conn.dead = true // accepted, never connected, never answered
      client.on('data', () => {})
      return
    }
    const upstream = connect(targetPort, '127.0.0.1')
    conn.upstream = upstream
    upstream.on('error', cleanup)
    upstream.on('close', cleanup)
    client.on('data', (d) => !conn.dead && upstream.write(d))
    upstream.on('data', (d) => !conn.dead && client.write(d))
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        get mode() {
          return mode
        },
        drop(kind) {
          mode = kind
          for (const conn of [...conns]) {
            if (kind === 'reset') {
              conn.client.destroy()
              conn.upstream?.destroy()
            } else {
              conn.dead = true
            }
          }
        },
        restore() {
          mode = 'up'
        },
        close: () => {
          for (const conn of conns) {
            conn.client.destroy()
            conn.upstream?.destroy()
          }
          server.close()
        }
      })
    )
  )
}
