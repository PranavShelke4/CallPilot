/**
 * Phone link: a phone on the same network mirrors Row 2 (Them's live turn, the detected
 * question) and the answer panel in large text, with Answer / Deeper / Shorter buttons.
 *
 * CallPilot runs a small HTTPS + WebSocket server on a random port; "Pair phone" (⋮ menu) shows
 * a QR code with the address and a one-time token (in the URL fragment, so it's never sent in a
 * request line). The page sends the token over the WebSocket and gets a device key back for
 * reconnects; the token can't be used again. LAN addresses only. The token and every device key
 * expire when the session ends.
 */
import type { AnswerKind, AnswerState } from './assist'

/** What the phone shows (a snapshot, sent when it changes). */
export interface PhoneState {
  listening: boolean
  /** Them's latest turn (Row 2) and whether they're still speaking. */
  them: { text: string; speaking: boolean }
  /** The latest detected question, if recent. */
  question: string | null
  /** The latest answer (with its Deeper part, if one streams under it). */
  answer: {
    id: string
    /** The question, or the quick action's name. */
    title: string
    text: string
    state: AnswerState
    kind: AnswerKind
    deeper: { text: string; state: AnswerState } | null
  } | null
}

export type PhoneAction = 'answer' | 'deeper' | 'shorter'

/** Phone → CallPilot. */
export type PhoneClientMessage =
  | { type: 'hello'; token: string }
  | { type: 'hello'; device: string }
  | { type: 'action'; action: PhoneAction; id?: string | undefined }

/** CallPilot → phone. */
export type PhoneServerMessage =
  | { type: 'welcome'; device: string }
  | { type: 'denied'; reason: string }
  | { type: 'state'; state: PhoneState }
  | { type: 'notice'; text: string; tone: 'info' | 'error' }

/** What the overlay shows: Row 1's indicator and the pairing view. */
export interface PhoneStatus {
  /** The server is running. */
  running: boolean
  devices: number
  /** An unused pairing token exists (the QR code is valid until `expiresAt`). */
  pairing: { url: string; qr: string; expiresAt: number; fingerprint: string } | null
  /** No LAN address found (Wi-Fi off, or only virtual adapters). */
  problem?: string | undefined
}

/** An unused pairing token lasts this long (and always ends with the session). */
export const PAIRING_TOKEN_MS = 10 * 60 * 1000
export const MAX_PHONE_DEVICES = 3
/** Phones get a hello this fast or they're disconnected. */
export const PHONE_HELLO_MS = 5000
/** One action per this long per device. */
export const PHONE_ACTION_INTERVAL_MS = 600
export const PHONE_MAX_MESSAGE_BYTES = 2048

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/

/** Checks a message from the phone (anything else is dropped). */
export function parsePhoneMessage(raw: string): PhoneClientMessage | null {
  if (raw.length > PHONE_MAX_MESSAGE_BYTES) return null
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const m = data as Record<string, unknown>
  if (m['type'] === 'hello') {
    if (typeof m['token'] === 'string' && TOKEN.test(m['token'])) {
      return { type: 'hello', token: m['token'] }
    }
    if (typeof m['device'] === 'string' && TOKEN.test(m['device'])) {
      return { type: 'hello', device: m['device'] }
    }
    return null
  }
  if (m['type'] === 'action') {
    const action = m['action']
    if (action !== 'answer' && action !== 'deeper' && action !== 'shorter') return null
    const id = m['id']
    if (id !== undefined && (typeof id !== 'string' || id.length > 64)) return null
    return { type: 'action', action, id: id as string | undefined }
  }
  return null
}

/**
 * Whether a remote address is on the local network: private IPv4 (10/8, 172.16/12,
 * 192.168/16), link-local, loopback, and IPv6 unique-local / link-local / loopback (also
 * IPv4-mapped IPv6).
 */
export function isLanAddress(address: string | undefined): boolean {
  if (!address) return false
  const a = address
    .toLowerCase()
    .replace(/^::ffff:(?=\d+\.)/, '')
    .replace(/%.*$/, '')
  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (v4) {
    const [p, q] = [Number(v4[1]), Number(v4[2])]
    return (
      p === 10 ||
      p === 127 ||
      (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) ||
      (p === 169 && q === 254)
    )
  }
  if (a === '::1') return true
  return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a)
}

/** Names of adapters that aren't the real network (VMs, WSL, Docker, VPN taps). */
const VIRTUAL =
  /vethernet|virtualbox|vmware|vmnet|hyper-v|wsl|docker|br-|veth|loopback|tailscale|zerotier|utun|tap|tun/i

/**
 * The address to put in the QR code: a private IPv4 on a real adapter, 192.168.x preferred
 * (home Wi-Fi), then 10.x, then 172.16–31.
 */
export function pickLanAddress(
  interfaces: Record<
    string,
    readonly { address: string; family: string | number; internal: boolean }[] | undefined
  >
): { best: string | null; all: string[] } {
  const found: { address: string; score: number }[] = []
  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const info of addrs ?? []) {
      const v4 = info.family === 'IPv4' || info.family === 4
      if (!v4 || info.internal || !isLanAddress(info.address)) continue
      if (info.address.startsWith('127.') || info.address.startsWith('169.254.')) continue
      let score = info.address.startsWith('192.168.') ? 3 : info.address.startsWith('10.') ? 2 : 1
      if (VIRTUAL.test(name)) score -= 10
      found.push({ address: info.address, score })
    }
  }
  found.sort((x, y) => y.score - x.score)
  const real = found.filter((f) => f.score > 0)
  return { best: real[0]?.address ?? null, all: found.map((f) => f.address) }
}
