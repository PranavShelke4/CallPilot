import { createPrivateKey } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createSelfSignedCert, inspectCert } from './cert'

describe('createSelfSignedCert', () => {
  it('makes a valid self-signed certificate for the LAN addresses and localhost', () => {
    const now = new Date('2026-12-05T10:00:00Z')
    const id = createSelfSignedCert(['192.168.1.20', '10.0.0.5'], 30, now)
    const x509 = inspectCert(id.cert)
    expect(x509.subject).toBe('CN=CallPilot phone link')
    expect(x509.issuer).toBe(x509.subject)
    expect(x509.subjectAltName).toBe('DNS:localhost, IP Address:192.168.1.20, IP Address:10.0.0.5')
    expect(x509.checkIP('192.168.1.20')).toBe('192.168.1.20')
    expect(x509.checkHost('localhost')).toBe('localhost')
    // Signed by its own key, and the key matches.
    expect(x509.verify(x509.publicKey)).toBe(true)
    expect(x509.checkPrivateKey(createPrivateKey(id.key))).toBe(true)
    expect(new Date(x509.validFrom).getTime()).toBeLessThan(now.getTime())
    expect(new Date(x509.validTo).getTime()).toBeGreaterThan(now.getTime() + 29 * 86_400_000)
    expect(id.fingerprint).toBe(x509.fingerprint256)
  })

  it('a new key and serial each time', () => {
    const a = createSelfSignedCert([])
    const b = createSelfSignedCert([])
    expect(a.key).not.toBe(b.key)
    expect(inspectCert(a.cert).serialNumber).not.toBe(inspectCert(b.cert).serialNumber)
  })
})
