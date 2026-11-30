import { useCallback, useEffect, useRef, useState } from 'react'
import type { CaptureTestResult, CaptureVerdict, StealthInfo } from '@shared/stealth'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const card = 'rounded-xl border border-glass-border bg-surface p-5'

// ---------------------------------------------------------------------------
// System info
// ---------------------------------------------------------------------------

const SUPPORT_TEXT: Record<StealthInfo['captureExclusion'], { label: string; tone: string }> = {
  supported: {
    label: 'Supported: the overlay is fully excluded from capture',
    tone: 'text-success'
  },
  'black-box': {
    label: 'Not supported: captures show a black box where the overlay is (needs Windows 10 2004+)',
    tone: 'text-danger'
  },
  unknown: { label: 'Unknown: could not read the Windows build', tone: 'text-warning' },
  'not-windows': { label: 'Not applicable (not Windows)', tone: 'text-muted' }
}

function SystemInfo({ info }: { info: StealthInfo | null }) {
  const support = info ? SUPPORT_TEXT[info.captureExclusion] : null
  return (
    <section className={card}>
      <h2 className="text-sm font-semibold text-fg">This computer</h2>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <dt className="text-muted">Windows build</dt>
        <dd>{info ? (info.windowsBuild ?? '-') : '…'}</dd>
        <dt className="text-muted">WDA_EXCLUDEFROMCAPTURE</dt>
        <dd className={support?.tone}>{support?.label ?? '…'}</dd>
        <dt className="text-muted">Stealth mode</dt>
        <dd className={info?.stealthMode === false ? 'text-danger' : undefined}>
          {info ? (info.stealthMode ? 'On' : 'Off: turn it on under General') : '…'}
        </dd>
      </dl>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Capture test + live view
// ---------------------------------------------------------------------------

const VERDICT_STYLE: Record<CaptureVerdict, { label: string; className: string }> = {
  pass: { label: 'PASS', className: 'border-success/30 bg-success/10 text-success' },
  fail: { label: 'FAIL', className: 'border-danger/30 bg-danger/10 text-danger' },
  inconclusive: { label: 'INCONCLUSIVE', className: 'border-warning/30 bg-warning/10 text-warning' }
}

function CapturedImage({
  result,
  showReference
}: {
  result: CaptureTestResult
  showReference: boolean
}) {
  const r = result.overlayRegion
  return (
    <div className="relative overflow-hidden rounded-md border border-glass-border bg-accent">
      <img
        src={showReference ? result.referenceImage : result.testImage}
        alt={
          showReference
            ? 'Screen capture with the overlay hidden'
            : 'Screen capture with the overlay shown'
        }
        className="block w-full"
      />
      <div
        className="pointer-events-none absolute border-2 border-dashed border-accent"
        style={{
          left: `${r.x * 100}%`,
          top: `${r.y * 100}%`,
          width: `${r.width * 100}%`,
          height: `${r.height * 100}%`
        }}
        title="Where the overlay is"
      />
    </div>
  )
}

function LiveView() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)

  const stop = useCallback(() => {
    setStream((current) => {
      current?.getTracks().forEach((t) => t.stop())
      return null
    })
  }, [])

  const start = async () => {
    setError(null)
    try {
      const media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      media.getVideoTracks()[0]?.addEventListener('ended', stop)
      setStream(media)
    } catch (e) {
      setError(message(e))
    }
  }

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream
  }, [stream])

  useEffect(() => stop, [stop])

  return (
    <div className="flex flex-col gap-2">
      <div className="relative aspect-video overflow-hidden rounded-md border border-glass-border bg-accent">
        <video ref={videoRef} autoPlay muted playsInline className="h-full w-full object-contain" />
        {!stream && (
          <div className="absolute inset-0 grid place-items-center text-xs text-subtle">
            Live view is off
          </div>
        )}
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => (stream ? stop() : void start())}
          className="rounded-md border border-glass-border px-3 py-1 text-xs font-medium hover:bg-hover"
        >
          {stream ? 'Stop live view' : 'Start live view'}
        </button>
        {error && <span className="text-xs text-danger">{error}</span>}
      </div>
    </div>
  )
}

function CaptureTest({ onDone }: { onDone: () => void }) {
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<CaptureTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showReference, setShowReference] = useState(false)

  const run = async () => {
    setRunning(true)
    setError(null)
    try {
      setResult(await bridge().invoke('stealth:runCaptureTest'))
      setShowReference(false)
    } catch (e) {
      setError(message(e))
    } finally {
      setRunning(false)
      onDone()
    }
  }

  const verdict = result ? VERDICT_STYLE[result.verdict] : null

  return (
    <section className={card}>
      <div className="flex items-start justify-between gap-6">
        <div>
          <h2 className="text-sm font-semibold text-fg">Capture test</h2>
          <p className="mt-1 max-w-xl text-xs text-muted">
            Captures your screen the way screen-sharing apps do, once with the overlay hidden and
            once with it shown (filled with magenta), then checks the overlay&apos;s area.
            Don&apos;t run this while you are sharing your screen.
          </p>
        </div>
        <button
          type="button"
          disabled={running}
          onClick={() => void run()}
          className="shrink-0 rounded-lg bg-accent px-4 py-1.5 text-sm font-medium text-white hover:bg-accent disabled:opacity-50"
        >
          {running ? 'Capturing…' : 'Capture test'}
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>
      )}

      {result && verdict && (
        <div
          className={`mt-4 rounded-md border px-3 py-2 text-sm ${verdict.className}`}
          role="status"
        >
          <span className="font-bold">{verdict.label}</span> · {result.reason}
          <span className="mt-1 block text-xs opacity-75">
            {result.displayLabel} · difference from background {result.stats.meanAbsDiff} / 255 ·
            magenta {(result.stats.markerRatio * 100).toFixed(1)}% · black{' '}
            {(result.stats.blackRatio * 100).toFixed(1)}%
            {!result.markerShown && ' · no marker (stealth mode off)'}
          </span>
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-2">
          {result ? (
            <CapturedImage result={result} showReference={showReference} />
          ) : (
            <div className="grid aspect-video place-items-center rounded-md border border-dashed border-glass-border text-xs text-subtle">
              Run the capture test to see what screen capture sees
            </div>
          )}
          <div className="flex items-center gap-3 text-xs text-muted">
            <span>Captured image (dashed box: where the overlay is)</span>
            {result && (
              <button
                type="button"
                onClick={() => setShowReference((v) => !v)}
                className="rounded border border-glass-border px-2 py-0.5 hover:bg-hover"
              >
                {showReference ? 'Show with overlay' : 'Show without overlay'}
              </button>
            )}
          </div>
        </div>
        <LiveView />
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Manual checklist
// ---------------------------------------------------------------------------

type CheckState = 'untested' | 'pass' | 'fail'

const CHECKS = [
  {
    id: 'zoom',
    title: 'Zoom screen share',
    steps:
      'Start a meeting, click Share Screen and pick your whole screen (not a single window). Start a local recording, or join from a second device, and check the overlay is not there.'
  },
  {
    id: 'teams',
    title: 'Microsoft Teams screen share',
    steps:
      'In a meeting, click Share and choose Screen. Look at the shared view from a second device, or record the meeting and check the recording.'
  },
  {
    id: 'meet',
    title: 'Google Meet screen share (Chrome)',
    steps:
      'In Chrome, click Present now, then Your entire screen. Check the presentation preview tile in the meeting.'
  },
  {
    id: 'obs',
    title: 'OBS display capture',
    steps:
      'Add a Display Capture source. Check the preview with both capture methods (DXGI Desktop Duplication and Windows 10 (1903 and up)).'
  },
  {
    id: 'snipping',
    title: 'Windows Snipping Tool',
    steps: 'Press Win+Shift+S, take a full-screen snip, and paste it into Paint.'
  },
  {
    id: 'prtscn',
    title: 'Win+PrtScn screenshot',
    steps: 'Press Win+PrtScn, then open the newest file in Pictures\\Screenshots.'
  },
  {
    id: 'gamebar',
    title: 'Xbox Game Bar recording',
    steps:
      'Focus an app under the overlay, press Win+Alt+R to record a few seconds, press it again to stop, then play the clip from Videos\\Captures.'
  }
] as const

const STORAGE_KEY = 'callpilot.stealthChecklist'

function loadChecks(): Record<string, CheckState> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, CheckState>
  } catch {
    return {}
  }
}

function Checklist() {
  const [states, setStates] = useState<Record<string, CheckState>>(loadChecks)

  const set = (id: string, state: CheckState) => {
    setStates((prev) => {
      const next = { ...prev, [id]: prev[id] === state ? 'untested' : state }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        // Storage unavailable: results just won't be remembered.
      }
      return next
    })
  }

  const done = CHECKS.filter((c) => (states[c.id] ?? 'untested') !== 'untested').length

  return (
    <section className={card}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-fg">Manual checks</h2>
        <span className="text-xs text-muted">
          {done}/{CHECKS.length} tested
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Each app captures the screen its own way. With the overlay visible on your screen, try each
        one and mark the result. Sharing a single window never includes the overlay, so always share
        or capture the entire screen.
      </p>
      <ul className="mt-3 divide-y divide-glass-border">
        {CHECKS.map((check) => {
          const state = states[check.id] ?? 'untested'
          return (
            <li key={check.id} className="flex items-start justify-between gap-6 py-3">
              <div className="text-sm">
                <div className="font-medium">{check.title}</div>
                <p className="mt-0.5 text-xs text-muted">{check.steps}</p>
              </div>
              <div
                className="flex shrink-0 gap-1"
                role="group"
                aria-label={`${check.title} result`}
              >
                <button
                  type="button"
                  aria-pressed={state === 'pass'}
                  onClick={() => set(check.id, 'pass')}
                  className={`rounded-md border px-2 py-0.5 text-xs ${
                    state === 'pass'
                      ? 'border-success bg-success text-white'
                      : 'border-glass-border hover:bg-hover'
                  }`}
                >
                  Hidden
                </button>
                <button
                  type="button"
                  aria-pressed={state === 'fail'}
                  onClick={() => set(check.id, 'fail')}
                  className={`rounded-md border px-2 py-0.5 text-xs ${
                    state === 'fail'
                      ? 'border-danger bg-danger text-white'
                      : 'border-glass-border hover:bg-hover'
                  }`}
                >
                  Visible
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------------------

export function StealthTestPage() {
  const [info, setInfo] = useState<StealthInfo | null>(null)

  const refresh = useCallback(() => {
    void bridge()
      .invoke('stealth:getInfo')
      .then(setInfo)
      .catch(() => setInfo(null))
  }, [])

  useEffect(() => {
    refresh()
    return bridge().on('settings:changed', refresh)
  }, [refresh])

  return (
    <div className="space-y-4">
      <SystemInfo info={info} />
      <CaptureTest onDone={refresh} />
      <Checklist />
    </div>
  )
}
