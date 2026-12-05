/**
 * Phone link (src/shared/phone.ts): "Pair phone" starts the server (if needed) and issues a
 * one-time token shown as a QR code. Paired phones get the Row 2 + answer state (throttled
 * snapshots) and can press Answer / Deeper / Shorter. When the session ends, the token and every
 * device key are revoked and the server stops. Row 1 shows how many phones are connected.
 *
 * LAN only for now (a cloud relay may come later).
 */
import { networkInterfaces } from 'node:os'
import QRCode from 'qrcode'
import { IpcChannels } from '@shared/ipc'
import {
  pickLanAddress,
  isLanAddress,
  type PhoneAction,
  type PhoneState,
  type PhoneStatus
} from '@shared/phone'
import { latestThemTurn } from '../assist/context'
import {
  getAnswerHistory,
  onAssistActivity,
  recentDetectedQuestion,
  regenerateAnswer,
  runAssist
} from '../assist'
import { getAppState, onAppStateChanged } from '../appState'
import { createLogger } from '../logger'
import { onSessionEnded } from '../sessions'
import { getTranscriptSnapshot, onTranscriptUpdate } from '../stt'
import { BrowserWindow } from 'electron'
import { sendEvent } from '../ipc/events'
import { createSelfSignedCert, type TlsIdentity } from './cert'
import { PHONE_PAGE } from './page'
import { PhoneServer } from './server'

const log = createLogger('phone')

/** Snapshots go out at most this often (answer tokens stream much faster). */
const PUSH_MS = 120

let server: PhoneServer | null = null
let identity: { tls: TlsIdentity; ips: string[] } | null = null
let pairing: PhoneStatus['pairing'] = null
let problem: string | undefined
let expiryTimer: ReturnType<typeof setTimeout> | null = null

export function phoneState(): PhoneState {
  const segments = getTranscriptSnapshot().segments
  const turn = latestThemTurn(segments)
  const history = getAnswerHistory()
  const top = [...history].reverse().find((e) => !e.parentId)
  const child = top ? [...history].reverse().find((e) => e.parentId === top.id) : undefined
  return {
    listening: getAppState().listening,
    them: {
      text: turn
        .map((s) => s.text.trim())
        .join(' ')
        .slice(-600),
      speaking: turn.length > 0 && !turn[turn.length - 1]!.isFinal
    },
    question: recentDetectedQuestion()?.question ?? null,
    answer: top
      ? {
          id: top.id,
          title: top.question ?? top.action ?? '',
          text: top.text,
          state: top.state,
          kind: top.kind,
          deeper: child ? { text: child.text, state: child.state } : null
        }
      : null
  }
}

function runAction(action: PhoneAction, id: string | undefined): string | null {
  if (action === 'answer') {
    runAssist()
    return null
  }
  const entry = id ? getAnswerHistory().find((e) => e.id === id) : undefined
  if (!entry) return 'That answer is no longer on screen.'
  const started = regenerateAnswer(entry.id, action)
  return started ? null : 'Can’t do that right now. Wait for the answer to finish.'
}

export function getPhoneStatus(): PhoneStatus {
  if (pairing && server && !server.pairingOpen) pairing = null
  return {
    running: server?.running ?? false,
    devices: server?.deviceCount ?? 0,
    pairing,
    problem
  }
}

function pushStatus(): void {
  const status = getPhoneStatus()
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win.webContents, IpcChannels.events.PhoneChanged, status)
  }
}

/** The server stops when nothing is paired and the QR code has expired or was used up. */
function stopIfIdle(): void {
  if (server && !server.pairingOpen && server.pairedCount === 0) void stopPhone()
}

let pushTimer: ReturnType<typeof setTimeout> | null = null
function schedulePush(): void {
  if (!server || server.deviceCount === 0 || pushTimer) return
  pushTimer = setTimeout(() => {
    pushTimer = null
    server?.pushState()
  }, PUSH_MS)
}

onTranscriptUpdate(schedulePush)
onAssistActivity(schedulePush)
onAppStateChanged(schedulePush)
onSessionEnded(() => {
  if (server) {
    log.info('Session ended: phone pairing revoked')
    void stopPhone()
  }
})

/** Starts the server if needed and shows a new QR code (an older unused one stops working). */
export async function startPairing(): Promise<PhoneStatus> {
  const lan = pickLanAddress(networkInterfaces())
  if (!lan.best) {
    problem = 'No local network found. Connect this computer to Wi-Fi or Ethernet and try again.'
    pairing = null
    pushStatus()
    return getPhoneStatus()
  }
  problem = undefined
  const best = lan.best
  const ips = lan.all
  // The network changed since the certificate was made: a new one (and a new server).
  if (identity && ips.join() !== identity.ips.join()) {
    await stopPhone()
    identity = null
  }
  identity ??= { tls: createSelfSignedCert(ips), ips }
  if (!server) {
    const tls = identity.tls
    server = new PhoneServer({
      tls,
      hosts: () => [...(identity?.ips ?? []), 'localhost', '127.0.0.1'],
      allowRemote: isLanAddress,
      page: PHONE_PAGE,
      state: phoneState,
      onAction: runAction,
      onDevicesChanged: (count) => {
        log.info(`Phones connected: ${count}`)
        pushStatus()
        if (count > 0) schedulePush()
      },
      log
    })
    await server.start()
  }
  const { token, expiresAt } = server.issueToken()
  const url = `https://${best}:${server.listeningPort}/#t=${token}`
  pairing = {
    url,
    qr: await QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: 'M' }),
    expiresAt,
    fingerprint: identity.tls.fingerprint
  }
  if (expiryTimer) clearTimeout(expiryTimer)
  expiryTimer = setTimeout(
    () => {
      pushStatus()
      stopIfIdle()
    },
    expiresAt - Date.now() + 50
  )
  expiryTimer.unref?.()
  pushStatus()
  return getPhoneStatus()
}

/** Hides the QR code (the token stops working; connected phones stay). */
export function cancelPairing(): PhoneStatus {
  server?.cancelToken()
  pairing = null
  stopIfIdle()
  pushStatus()
  return getPhoneStatus()
}

/** Disconnects every phone, revokes the token and device keys, and stops the server. */
export async function stopPhone(): Promise<PhoneStatus> {
  if (expiryTimer) clearTimeout(expiryTimer)
  expiryTimer = null
  pairing = null
  const s = server
  server = null
  await s?.stop()
  pushStatus()
  return getPhoneStatus()
}
