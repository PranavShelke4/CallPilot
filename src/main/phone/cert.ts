/**
 * A self-signed TLS certificate for the phone link (ECDSA P-256, SHA-256), made with Node's
 * crypto and a minimal DER encoder, so no extra dependency. New for each app run and kept in
 * memory only. The phone's browser warns about it once (it isn't signed by a CA); the link is
 * still encrypted.
 */
import { generateKeyPairSync, randomBytes, sign, X509Certificate, createHash } from 'node:crypto'

// --- DER ---

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n])
  const bytes: number[] = []
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), length(content.length), content])
}

const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items))
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items))
const octets = (b: Buffer) => tlv(0x04, b)
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'))
const explicit = (n: number, content: Buffer) => tlv(0xa0 + n, content)
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]))

function integer(b: Buffer): Buffer {
  // Positive: a leading 0x00 when the high bit is set.
  return tlv(0x02, b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b)
}

function oid(dotted: string): Buffer {
  const parts = dotted.split('.').map(Number)
  const out = [40 * parts[0]! + parts[1]!]
  for (const p of parts.slice(2)) {
    const chunk: number[] = [p & 0x7f]
    for (let v = p >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80)
    out.push(...chunk)
  }
  return tlv(0x06, Buffer.from(out))
}

function utcTime(d: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, '0')
  const s =
    p(d.getUTCFullYear() % 100) +
    p(d.getUTCMonth() + 1) +
    p(d.getUTCDate()) +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    p(d.getUTCSeconds()) +
    'Z'
  return tlv(0x17, Buffer.from(s, 'ascii'))
}

function ipBytes(ip: string): Buffer | null {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (v4) return Buffer.from(v4.slice(1).map(Number))
  return null
}

const ECDSA_SHA256 = '1.2.840.10045.4.3.2'
const COMMON_NAME = '2.5.4.3'
const SUBJECT_ALT_NAME = '2.5.29.17'
const BASIC_CONSTRAINTS = '2.5.29.19'

export interface TlsIdentity {
  key: string
  cert: string
  /** SHA-256 of the certificate, "AB:CD:…" (to compare with what the phone shows). */
  fingerprint: string
}

/** A certificate for `ips` (IPv4) and localhost, valid from yesterday for `days`. */
export function createSelfSignedCert(
  ips: readonly string[],
  days = 30,
  now = new Date()
): TlsIdentity {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const serial = randomBytes(16)
  serial[0] = serial[0]! & 0x7f
  const name = seq(set(seq(oid(COMMON_NAME), utf8('CallPilot phone link'))))
  const notBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const notAfter = new Date(now.getTime() + days * 24 * 60 * 60 * 1000)

  const altNames = [
    tlv(0x82, Buffer.from('localhost', 'ascii')), // dNSName
    ...ips
      .map(ipBytes)
      .filter((b): b is Buffer => b !== null)
      .map((b) => tlv(0x87, b)) // iPAddress
  ]
  const extensions = explicit(
    3,
    seq(
      seq(oid(SUBJECT_ALT_NAME), octets(seq(...altNames))),
      seq(oid(BASIC_CONSTRAINTS), bool(true), octets(seq()))
    )
  )

  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))), // v3
    integer(serial),
    seq(oid(ECDSA_SHA256)),
    name,
    seq(utcTime(notBefore), utcTime(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions
  )
  const signature = sign('sha256', tbs, privateKey) // DER-encoded ECDSA signature
  const der = seq(
    tbs,
    seq(oid(ECDSA_SHA256)),
    tlv(0x03, Buffer.concat([Buffer.from([0]), signature]))
  )
  const b64 = der.toString('base64').replace(/.{64}/g, '$&\n')
  const cert = `-----BEGIN CERTIFICATE-----\n${b64.trimEnd()}\n-----END CERTIFICATE-----\n`
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert,
    fingerprint: createHash('sha256')
      .update(der)
      .digest('hex')
      .toUpperCase()
      .replace(/(..)(?!$)/g, '$1:')
  }
}

/** Parses the certificate back (tests, and a sanity check before serving it). */
export function inspectCert(pem: string): X509Certificate {
  return new X509Certificate(pem)
}
