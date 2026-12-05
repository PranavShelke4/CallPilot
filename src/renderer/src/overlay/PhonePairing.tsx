import { useEffect, useState } from 'react'
import type { PhoneStatus } from '@shared/phone'
import { bridge } from '../lib/bridge'
import { PhoneIcon } from '../components/icons'
import { usePhoneStatus } from './usePhoneStatus'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

/** Row 1: shown while a phone is connected; a click opens ⋮ › Pair phone. */
export function PhoneIndicator({
  status,
  onClick
}: {
  status: PhoneStatus | null
  onClick: () => void
}) {
  const devices = status?.devices ?? 0
  if (devices === 0) return null
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${devices} phone${devices === 1 ? '' : 's'} connected (phone link)`}
      aria-label={`${devices} phone${devices === 1 ? '' : 's'} connected`}
      className="cp-focus no-drag flex h-8 shrink-0 items-center gap-1 rounded-pill bg-emerald-400/15 px-2 text-caption font-medium text-emerald-200 hover:bg-emerald-400/25"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
      <PhoneIcon width={14} height={14} />
      {devices > 1 && devices}
    </button>
  )
}

function useCountdown(until: number | undefined): string | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!until) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [until])
  if (!until) return null
  const left = Math.max(0, Math.round((until - now) / 1000))
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
}

/**
 * ⋮ › Pair phone: a QR code with the address and a one-time token. Opening it makes a new code
 * unless a phone is already connected (then "Pair another phone").
 */
export function PhonePairView({ onBack }: { onBack: () => void }) {
  const status = usePhoneStatus()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const countdown = useCountdown(status?.pairing?.expiresAt)

  const run = (channel: 'phone:pair' | 'phone:disconnect' | 'phone:cancelPairing') => {
    setError(null)
    setBusy(true)
    bridge()
      .invoke(channel)
      .catch((e: unknown) => setError(message(e)))
      .finally(() => setBusy(false))
  }

  // First open: a fresh code, unless a phone is already connected or a code is showing.
  useEffect(() => {
    let cancelled = false
    void bridge()
      .invoke('phone:status')
      .then((s) => {
        if (cancelled || s.devices > 0 || s.pairing) return
        return bridge().invoke('phone:pair')
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(message(e))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const devices = status?.devices ?? 0
  const pairing = status?.pairing ?? null
  const origin = pairing ? pairing.url.replace(/\/#.*$/, '') : null

  return (
    <div role="menu" aria-label="Pair phone" className="flex flex-col gap-2 p-3 text-label">
      <p className="font-semibold text-fg">Pair phone</p>
      {devices > 0 && (
        <p className="flex items-center gap-2 text-emerald-200">
          <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden />
          {devices} phone{devices === 1 ? '' : 's'} connected
        </p>
      )}
      {status?.problem && <p className="text-caption text-amber-200">{status.problem}</p>}
      {pairing ? (
        <>
          <img
            src={pairing.qr}
            alt="QR code to open CallPilot on your phone"
            width={200}
            height={200}
            className="mx-auto rounded-md bg-white p-1"
          />
          <p className="text-caption text-muted">
            Scan with your phone’s camera (same Wi-Fi). The code works once
            {countdown ? `, for ${countdown}` : ''} and expires when the session ends.
          </p>
          <p className="text-caption text-muted">
            Your phone will say the connection isn’t private: the link is encrypted with a
            certificate CallPilot made itself. Tap Advanced, then Proceed / Visit.
          </p>
          <p className="text-caption break-all text-subtle" title={pairing.fingerprint}>
            {origin} · cert {pairing.fingerprint.slice(0, 11)}…
          </p>
          <button
            type="button"
            className="cp-focus self-start text-caption text-subtle underline hover:text-fg"
            onClick={() => run('phone:cancelPairing')}
          >
            Cancel code
          </button>
        </>
      ) : (
        !status?.problem &&
        (busy ? (
          <p className="text-caption text-muted">Starting…</p>
        ) : (
          <button
            type="button"
            className="cp-focus h-8 self-start rounded-control bg-accent/15 px-3 text-label text-accent hover:bg-accent/25"
            onClick={() => run('phone:pair')}
          >
            {devices > 0 ? 'Pair another phone' : 'Show a new code'}
          </button>
        ))
      )}
      {status?.problem && (
        <button
          type="button"
          className="cp-focus h-8 self-start rounded-control px-3 text-label text-accent hover:bg-hover"
          onClick={() => run('phone:pair')}
        >
          Try again
        </button>
      )}
      <p className="text-caption text-subtle">
        Can’t load the page? Allow CallPilot through the firewall on private networks.
      </p>
      {error && <p className="text-caption text-danger">{error}</p>}
      <div className="flex items-center justify-between">
        <button
          type="button"
          role="menuitem"
          onClick={onBack}
          className="cp-focus h-8 rounded-control px-2 text-label text-fg hover:bg-hover"
        >
          Back
        </button>
        {(devices > 0 || status?.running) && (
          <button
            type="button"
            onClick={() => run('phone:disconnect')}
            className="cp-focus h-8 rounded-control px-2 text-label text-subtle hover:text-danger"
          >
            {devices > 0 ? 'Disconnect phones' : 'Stop phone link'}
          </button>
        )}
      </div>
    </div>
  )
}
