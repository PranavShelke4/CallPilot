import { describe, expect, it } from 'vitest'
import { isLanAddress, parsePhoneMessage, pickLanAddress } from './phone'

describe('isLanAddress', () => {
  it('accepts private, link-local and loopback addresses only', () => {
    for (const a of [
      '192.168.1.5',
      '10.2.3.4',
      '172.16.0.1',
      '172.31.255.1',
      '127.0.0.1',
      '::ffff:192.168.0.9',
      '::1',
      'fe80::1%12',
      'fd12:3456::1'
    ]) {
      expect(isLanAddress(a), a).toBe(true)
    }
    for (const a of [
      '8.8.8.8',
      '172.32.0.1',
      '100.64.0.1',
      '::ffff:1.2.3.4',
      '2001:db8::1',
      '',
      undefined
    ]) {
      expect(isLanAddress(a), String(a)).toBe(false)
    }
  })
})

describe('pickLanAddress', () => {
  it('prefers home Wi-Fi on a real adapter, skipping virtual ones', () => {
    const picked = pickLanAddress({
      'vEthernet (WSL)': [{ address: '192.168.80.1', family: 'IPv4', internal: false }],
      'Wi-Fi': [
        { address: 'fe80::1', family: 'IPv6', internal: false },
        { address: '10.0.0.12', family: 'IPv4', internal: false }
      ],
      Ethernet: [{ address: '192.168.1.20', family: 4, internal: false }],
      Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }]
    })
    expect(picked.best).toBe('192.168.1.20')
    expect(picked.all).toEqual(['192.168.1.20', '10.0.0.12', '192.168.80.1'])
    expect(
      pickLanAddress({ Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] }).best
    ).toBeNull()
    expect(
      pickLanAddress({
        'vEthernet (WSL)': [{ address: '172.20.0.1', family: 'IPv4', internal: false }]
      }).best
    ).toBeNull()
  })
})

describe('parsePhoneMessage', () => {
  const token = 'A'.repeat(32)
  it('accepts hello and the three actions', () => {
    expect(parsePhoneMessage(JSON.stringify({ type: 'hello', token }))).toEqual({
      type: 'hello',
      token
    })
    expect(parsePhoneMessage(JSON.stringify({ type: 'hello', device: token }))).toEqual({
      type: 'hello',
      device: token
    })
    expect(parsePhoneMessage('{"type":"action","action":"deeper","id":"a1"}')).toEqual({
      type: 'action',
      action: 'deeper',
      id: 'a1'
    })
  })
  it('drops everything else', () => {
    for (const raw of [
      'nope',
      '[]',
      '{"type":"hello","token":"short"}',
      '{"type":"hello","token":"has spaces in it but long enough"}',
      '{"type":"action","action":"delete"}',
      '{"type":"action","action":"answer","id":5}',
      '{"type":"other"}',
      JSON.stringify({ type: 'hello', token: 'A'.repeat(3000) })
    ]) {
      expect(parsePhoneMessage(raw), raw).toBeNull()
    }
  })
})
