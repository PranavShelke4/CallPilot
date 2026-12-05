import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import type { PhoneState } from '@shared/phone'
import { PHONE_PAGE } from './page'

/** Runs the page in jsdom with a fake WebSocket; returns the DOM and the socket. */
function load(hash = '#t=' + 'T'.repeat(32)) {
  const dom = new JSDOM(PHONE_PAGE.html.replace('<script src="/app.js"></script>', ''), {
    url: `https://192.168.1.20:5000/${hash}`,
    runScripts: 'outside-only'
  })
  const sent: unknown[] = []
  const sockets: FakeSocket[] = []
  class FakeSocket {
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((ev: { data: string }) => void) | null = null
    onclose: ((ev: { code: number }) => void) | null = null
    constructor(public url: string) {
      sockets.push(this)
    }
    send(data: string) {
      sent.push(JSON.parse(data))
    }
    close() {}
    open() {
      this.readyState = 1
      this.onopen?.()
    }
    receive(message: unknown) {
      this.onmessage?.({ data: JSON.stringify(message) })
    }
  }
  const win = dom.window as unknown as Record<string, unknown>
  win['WebSocket'] = FakeSocket
  dom.window.eval(PHONE_PAGE.js)
  const $ = (id: string) => dom.window.document.getElementById(id)!
  return { dom, $, sent, socket: sockets[0]!, sockets }
}

const state = (patch: Partial<PhoneState> = {}): PhoneState => ({
  listening: true,
  them: { text: 'Tell me about a hard bug.', speaking: true },
  question: 'Tell me about a hard bug.',
  answer: {
    id: 'a1',
    title: 'Tell me about a hard bug.',
    text: '**Situation:** a race in `checkout`.\n- Found it with logs\n- Fixed with a lock\n<img src=x onerror=alert(1)>',
    state: 'done',
    kind: 'answer',
    deeper: null
  },
  ...patch
})

describe('phone page', () => {
  it('pairs with the token from the fragment (then forgets it) and keeps the device key', () => {
    const { dom, socket, sent } = load()
    expect(socket.url).toBe('wss://192.168.1.20:5000/ws')
    expect(dom.window.location.hash).toBe('')
    socket.open()
    expect(sent).toEqual([{ type: 'hello', token: 'T'.repeat(32) }])
    socket.receive({ type: 'welcome', device: 'D'.repeat(32) })
    expect(dom.window.sessionStorage.getItem('cp-device')).toBe('D'.repeat(32))
  })

  it('renders Row 2 and the answer as text (markdown subset, no HTML), and sends actions', () => {
    const { $, socket, sent } = load()
    socket.open()
    socket.receive({ type: 'state', state: state() })
    expect($('status').textContent).toBe('Listening')
    expect($('them').textContent).toBe('Tell me about a hard bug.')
    expect($('speaking').hidden).toBe(false)
    expect($('question').textContent).toBe('Tell me about a hard bug.')
    const answer = $('answer')
    expect(answer.querySelector('strong')!.textContent).toBe('Situation:')
    expect(answer.querySelector('code')!.textContent).toBe('checkout')
    expect([...answer.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Found it with logs',
      'Fixed with a lock'
    ])
    // Model output with HTML stays text.
    expect(answer.querySelector('img')).toBeNull()
    expect(answer.textContent).toContain('<img src=x onerror=alert(1)>')

    ;($('btnDeeper') as HTMLButtonElement).click()
    expect(sent.at(-1)).toEqual({ type: 'action', action: 'deeper', id: 'a1' })
    ;($('btnAnswer') as HTMLButtonElement).click()
    expect(sent.at(-1)).toEqual({ type: 'action', action: 'answer', id: 'a1' })
  })

  it('disables Deeper / Shorter while streaming and shows the Deeper part', () => {
    const { $, socket } = load()
    socket.open()
    socket.receive({
      type: 'state',
      state: state({
        answer: {
          id: 'a1',
          title: 'Design a rate limiter',
          text: 'Use a token bucket.',
          state: 'streaming',
          kind: 'draft',
          deeper: { text: '```\ncode here\n```', state: 'streaming' }
        }
      })
    })
    expect(($('btnDeeper') as HTMLButtonElement).disabled).toBe(true)
    expect(($('btnShorter') as HTMLButtonElement).disabled).toBe(true)
    expect($('answer').className).toBe('answer streaming draft')
    expect($('deeperWrap').hidden).toBe(false)
    expect($('deeper').querySelector('pre code')!.textContent).toBe('code here')
  })

  it('a denied link shows why and stops reconnecting', () => {
    const { $, socket, sockets } = load()
    socket.open()
    socket.receive({ type: 'denied', reason: 'This link has expired.' })
    socket.onclose?.({ code: 4001 })
    expect($('notice').textContent).toBe('This link has expired.')
    expect($('status').textContent).toBe('Disconnected')
    expect(sockets).toHaveLength(1)
  })

  it('without a token or device key, asks to scan the code', () => {
    const { $, socket, sent } = load('')
    socket.open()
    expect(sent).toEqual([])
    expect($('notice').textContent).toContain('Scan the QR code')
  })
})
