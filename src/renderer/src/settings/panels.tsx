/** The Settings window's newer controls: overlay preview, audio test, AI lanes, speed charts... */
import type { VoiceProfileView } from '@shared/ipc'
import { useEffect, useState } from 'react'
import type { AudioSource } from '@shared/audio'
import { ANSWER_FORMAT_LABELS, ANSWER_FORMATS, ANSWER_TONES } from '@shared/answers'
import { LLM_CONFIG, LLM_PROVIDERS, type LlmProviderId } from '@shared/llmModels'
import {
  STAGE_LABELS,
  type LatencyDiagnostics as LatencyDiagnosticsData,
  type StageStat,
  type WarmTtft
} from '@shared/latency'
import { glassColors } from '@shared/tokens'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { DEPTH_LENGTH, DEPTHS, DEPTH_LABELS, sampleAnswer } from '@shared/wizard'
import { Chip, LevelMeter, PillButton, Segmented, Select, Spinner, resolveTheme } from '@ui'
import { bridge } from '../lib/bridge'
import { AnswerMarkdown } from '../overlay/answer/Markdown'
import {
  capitalize,
  depthOf,
  errorText,
  nearestPreset,
  useOverlayWidth,
  WIDTH_PRESETS
} from './settingsLib'

type Save = (patch: AppSettingsPatch) => Promise<void>

// --- Appearance ---------------------------------------------------------------------------

export function WidthPresetControl() {
  const [width, set] = useOverlayWidth()
  return (
    <Segmented
      label="Overlay width"
      size="sm"
      options={WIDTH_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
      value={width === null ? 'standard' : nearestPreset(width)}
      onChange={set}
    />
  )
}

/**
 * A small copy of the overlay in the current theme, text size, opacity and width, drawn over a
 * busy "screen" so the see-through glass is visible. Updates as the settings change.
 */
export function OverlayPreview({ settings }: { settings: AppSettings }) {
  const [width] = useOverlayWidth()
  const [prefersLight, setPrefersLight] = useState(
    () => window.matchMedia('(prefers-color-scheme: light)').matches
  )
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const on = () => setPrefersLight(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  const theme = resolveTheme(settings.theme, prefersLight)
  const glass = glassColors(theme, settings.overlayOpacity)
  const dark = theme === 'dark'
  const scale = settings.overlayFontSize / 14
  const share = Math.min(1, (width ?? 760) / 960)
  return (
    <div
      aria-label="Overlay preview"
      className="relative overflow-hidden rounded-card border border-glass-border p-4"
      style={{
        background:
          'linear-gradient(135deg, #2b5876 0%, #4e4376 45%, #c06c84 100%), repeating-linear-gradient(0deg, transparent 0 14px, rgba(255,255,255,.06) 14px 15px)',
        backgroundBlendMode: 'overlay'
      }}
    >
      {/* Fake shared-screen content behind the glass */}
      <div aria-hidden className="absolute inset-x-4 top-4 space-y-2 opacity-70">
        {[90, 70, 82, 55, 76, 64].map((w, i) => (
          <div key={i} className="h-2 rounded-full bg-white/50" style={{ width: `${w}%` }} />
        ))}
      </div>
      <div
        className="relative mx-auto rounded-[14px] border shadow-pop transition-all duration-200"
        style={{
          width: `${Math.round(share * 100)}%`,
          minWidth: 260,
          background: glass.glass,
          borderColor: dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.1)',
          color: dark ? '#f5f6f8' : '#15161a',
          backdropFilter: 'blur(14px)'
        }}
      >
        <div
          className="flex items-center gap-2 border-b px-3 py-2"
          style={{
            borderColor: dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.08)',
            background: glass.strong
          }}
        >
          <span className="h-2 w-2 rounded-full bg-success" />
          <span style={{ fontSize: 11 * scale }} className="font-medium">
            Listening · 12:41
          </span>
          <span className="ml-auto flex gap-1">
            {['Answer', 'Shorter', 'End'].map((t) => (
              <span
                key={t}
                className="rounded-full px-2 py-0.5"
                style={{
                  fontSize: 10 * scale,
                  background:
                    t === 'End' ? '#e5484d' : dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.06)',
                  color: t === 'End' ? '#fff' : undefined
                }}
              >
                {t}
              </span>
            ))}
          </span>
        </div>
        <div className="space-y-1.5 px-3 py-2.5" style={{ fontSize: settings.overlayFontSize }}>
          <p style={{ opacity: 0.7, fontSize: 12 * scale }}>
            “How do you handle a failing deploy?”
          </p>
          <p className="font-medium">Roll back first, then find the cause:</p>
          <p>• Feature flags make the rollback one click</p>
          <p>• Canary 5% of traffic, watch error rates</p>
        </div>
      </div>
    </div>
  )
}

// --- Audio --------------------------------------------------------------------------------

/** Live Them / Me levels from the level stream (moves while listening or testing). */
export function AudioMeters() {
  const [levels, setLevels] = useState<Record<AudioSource, number>>({ system: 0, mic: 0 })
  useEffect(
    () =>
      bridge()
        .stream('level')
        .onMessage((l) => {
          const db = l.rms > 0 ? 20 * Math.log10(l.rms) : -100
          const level = Math.max(0, Math.min(1, (db + 50) / 40))
          setLevels((prev) => ({ ...prev, [l.source]: level }))
        }),
    []
  )
  return (
    <span className="inline-flex items-center gap-5">
      {(['system', 'mic'] as const).map((source) => (
        <span key={source} className="inline-flex items-center gap-2 text-label text-muted">
          {source === 'system' ? 'Them' : 'Me'}
          <LevelMeter
            level={levels[source]}
            bars={5}
            label={`${source === 'system' ? 'Them' : 'Me'} level`}
          />
        </span>
      ))}
    </span>
  )
}

const TEST_SECONDS = 10

/** Records 10 s of one source and plays it back (needs listening off). */
export function AudioTest() {
  const [source, setSource] = useState<AudioSource>('mic')
  const [left, setLeft] = useState<number | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  useEffect(() => {
    if (left === null || left <= 0) return
    const t = setTimeout(() => setLeft((n) => (n === null ? null : n - 1)), 1000)
    return () => clearTimeout(t)
  }, [left])

  const record = async () => {
    setError(null)
    setUrl(null)
    setLeft(TEST_SECONDS)
    try {
      const wav = await bridge().invoke('audio:testRecord', { source, seconds: TEST_SECONDS })
      setUrl(URL.createObjectURL(new Blob([wav.slice()], { type: 'audio/wav' })))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLeft(null)
    }
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Test source"
          size="sm"
          options={[
            { value: 'mic', label: 'Me (microphone)' },
            { value: 'system', label: 'Them (system audio)' }
          ]}
          value={source}
          onChange={setSource}
          {...(left !== null ? { className: 'pointer-events-none opacity-60' } : {})}
        />
        <PillButton
          label={left !== null ? `Recording… ${left} s` : `Test ${TEST_SECONDS} s`}
          variant="accent"
          disabled={left !== null}
          icon={left !== null ? <Spinner size={14} /> : undefined}
          onClick={() => void record()}
        />
      </div>
      {source === 'system' && left === null && !url && (
        <p className="text-caption text-subtle">Play something (a video) while it records.</p>
      )}
      {url && (
        <audio controls src={url} className="h-9 w-full max-w-md" aria-label="Test recording" />
      )}
      {error && <p className="text-label text-danger">{error}</p>}
    </div>
  )
}

// --- AI & Answers -------------------------------------------------------------------------

const providerOptions = LLM_PROVIDERS.map((p) => ({ value: p, label: LLM_CONFIG[p].label }))

function modelOptions(provider: LlmProviderId, auto: string) {
  return [
    { value: '', label: auto },
    ...LLM_CONFIG[provider].models.map((m) => ({ value: m.id, label: m.label }))
  ]
}

/** Quality lane: the provider + model that writes answers. */
export function QualityLane({ settings, save }: { settings: AppSettings; save: Save }) {
  const p = settings.llmProvider
  const def = LLM_CONFIG[p].models.find((m) => m.id === LLM_CONFIG[p].defaultModel)
  return (
    <span className="inline-flex gap-2">
      <Select
        label="Quality lane provider"
        value={p}
        options={providerOptions}
        onChange={(llmProvider) => void save({ llmProvider, llmModel: '' })}
      />
      <Select
        label="Quality lane model"
        className="w-52"
        value={settings.llmModel}
        options={modelOptions(p, `Default (${def?.label ?? LLM_CONFIG[p].defaultModel})`)}
        onChange={(llmModel) => void save({ llmModel })}
      />
    </span>
  )
}

/** Fast lane: question checks and other quick calls. */
export function FastLane({ settings, save }: { settings: AppSettings; save: Save }) {
  const p = settings.fastLlmProvider || settings.llmProvider
  const fast = LLM_CONFIG[p].models.find((m) => m.id === LLM_CONFIG[p].fastModel)
  return (
    <span className="inline-flex gap-2">
      <Select
        label="Fast lane provider"
        value={settings.fastLlmProvider}
        options={[
          { value: '', label: `Same (${LLM_CONFIG[settings.llmProvider].label})` },
          ...providerOptions
        ]}
        onChange={(fastLlmProvider) => void save({ fastLlmProvider, fastLlmModel: '' })}
      />
      <Select
        label="Fast lane model"
        className="w-52"
        value={settings.fastLlmModel}
        options={modelOptions(p, `Fastest (${fast?.label ?? LLM_CONFIG[p].fastModel})`)}
        onChange={(fastLlmModel) => void save({ fastLlmModel })}
      />
    </span>
  )
}

export function FormatControl({ settings, save }: { settings: AppSettings; save: Save }) {
  return (
    <Segmented
      label="Answer format"
      size="sm"
      options={ANSWER_FORMATS.map((f) => ({ value: f, label: ANSWER_FORMAT_LABELS[f] }))}
      value={settings.answerFormat}
      onChange={(answerFormat) => void save({ answerFormat })}
    />
  )
}

export function DepthControl({ settings, save }: { settings: AppSettings; save: Save }) {
  return (
    <Segmented
      label="Answer depth"
      size="sm"
      options={DEPTHS.map((d) => ({ value: d, label: DEPTH_LABELS[d] }))}
      value={depthOf(settings.answerLength)}
      onChange={(d) => void save({ answerLength: DEPTH_LENGTH[d] })}
    />
  )
}

export function ToneControl({ settings, save }: { settings: AppSettings; save: Save }) {
  return (
    <Segmented
      label="Answer tone"
      size="sm"
      options={ANSWER_TONES.map((t) => ({ value: t, label: capitalize(t) }))}
      value={settings.answerTone}
      onChange={(answerTone) => void save({ answerTone })}
    />
  )
}

export function SampleAnswer({ settings }: { settings: AppSettings }) {
  const text = sampleAnswer(
    {
      format: settings.answerFormat,
      depth: depthOf(settings.answerLength),
      tone: settings.answerTone
    },
    settings.sessionMode === 'sales' || settings.sessionMode === 'client-meeting'
      ? 'sales'
      : 'interview'
  )
  return (
    <div
      className="rounded-card border border-glass-border bg-glass p-4 text-body text-fg"
      style={{ fontSize: settings.overlayFontSize }}
    >
      <AnswerMarkdown text={text} />
      <p className="mt-3 text-caption text-subtle">
        Sample only (no AI call): it shows the shape your answers will take.
      </p>
    </div>
  )
}

// --- Speed --------------------------------------------------------------------------------

function quantile(values: number[], q: number): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const i = (s.length - 1) * q
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return Math.round(s[lo]! + (s[hi]! - s[lo]!) * (i - lo))
}

const ms = (v: number) => `${v.toLocaleString()} ms`

/** The ⚡ target: answers slower than this count as slow (and can trigger the suggestion). */
const SLOW_MS = 1500

/** ⚡ per answer, oldest first: one bar each, the 1.5 s target as a reference line. */
function LatencyChart({ title, values }: { title: string; values: number[] }) {
  const W = 300
  const H = 96
  const p50 = quantile(values, 0.5)
  const p95 = quantile(values, 0.95)
  const max = Math.max(SLOW_MS * 1.2, ...values) * 1.1
  const y = (v: number) => H - (v / max) * H
  const bw = values.length ? W / values.length : W
  return (
    <figure className="flex min-w-0 flex-1 flex-col gap-2 rounded-card border border-glass-border bg-glass p-3">
      <figcaption className="flex items-baseline justify-between gap-2 text-label">
        <span className="font-medium text-fg">{title}</span>
        <span className="text-muted tabular-nums">
          p50 <span className="text-fg">{ms(p50)}</span> · p95{' '}
          <span className="text-fg">{ms(p95)}</span>
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-24 w-full"
        role="img"
        aria-label={`${title}: p50 ${p50} ms, p95 ${p95} ms over ${values.length} answers`}
      >
        {values.map((v, i) => (
          <rect
            key={i}
            x={i * bw + bw * 0.15}
            width={Math.max(1, bw * 0.7)}
            y={y(v)}
            height={H - y(v)}
            rx={1.5}
            className="fill-accent/70 hover:fill-accent"
          >
            <title>{`Answer ${i + 1}: ${ms(v)}`}</title>
          </rect>
        ))}
        <line
          x1={0}
          x2={W}
          y1={y(SLOW_MS)}
          y2={y(SLOW_MS)}
          className="stroke-warning"
          strokeWidth={1}
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span className="flex gap-3 text-caption text-subtle">
        <span className="inline-flex items-center gap-1">
          <span className="h-0.5 w-3 border-t border-dashed border-warning" /> 1.5 s target
        </span>
        <span className="ml-auto">last {values.length} answers</span>
      </span>
    </figure>
  )
}

/**
 * p50 per stage as a bar, p95 as a tick, on one shared scale (so stages compare). The numbers
 * sit beside each bar in text ink; the list doubles as the table view.
 */
function StageBars({ stages }: { stages: StageStat[] }) {
  const shown = stages.filter((s) => s.count > 0)
  const max = Math.max(500, ...shown.map((s) => s.p95)) * 1.05
  const pct = (v: number) => `${Math.min(100, (v / max) * 100)}%`
  return (
    <figure className="flex flex-col gap-2 rounded-card border border-glass-border bg-glass p-3">
      <figcaption className="flex items-baseline justify-between gap-2 text-label">
        <span className="font-medium text-fg">Per stage (p50 bar, p95 tick)</span>
        <span className="text-caption text-subtle">last 50 answers</span>
      </figcaption>
      <ul className="flex flex-col gap-1.5">
        {stages.map((s) => {
          const info = STAGE_LABELS[s.stage]
          return (
            <li
              key={s.stage}
              className="grid grid-cols-[8.5rem_1fr_8rem] items-center gap-2 text-label"
              title={`${info.label}: ${info.detail}. ${
                s.count
                  ? `p50 ${ms(s.p50)}, p95 ${ms(s.p95)} over ${s.count} answers`
                  : 'no data yet'
              }`}
            >
              <span className="truncate text-fg">{info.label}</span>
              <span className="relative h-2.5 rounded-pill bg-glass-strong">
                {s.count > 0 && (
                  <>
                    <span
                      className="absolute inset-y-0 left-0 rounded-pill bg-accent"
                      style={{ width: pct(s.p50) }}
                    />
                    <span
                      aria-hidden
                      className="absolute -inset-y-0.5 w-0.5 rounded-pill bg-fg"
                      style={{ left: pct(s.p95) }}
                    />
                  </>
                )}
              </span>
              <span className="text-right text-muted tabular-nums">
                {s.count ? (
                  <>
                    <span className="text-fg">{s.p50.toLocaleString()}</span> /{' '}
                    {s.p95.toLocaleString()} ms
                  </>
                ) : (
                  '–'
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </figure>
  )
}

/** Providers' warm time to first token, fastest first, with the lane each one serves. */
function WarmTable({ warm }: { warm: WarmTtft[] }) {
  const max = Math.max(1, ...warm.map((w) => w.ttftMs))
  return (
    <figure className="flex flex-col gap-2 rounded-card border border-glass-border bg-glass p-3">
      <figcaption className="text-label font-medium text-fg">Warm time to first token</figcaption>
      {warm.length === 0 ? (
        <p className="text-label text-muted">
          Measured when a session starts (each lane), or for every provider with Measure providers.
        </p>
      ) : (
        <table className="w-full text-label">
          <thead className="text-caption text-subtle">
            <tr>
              <th className="pb-1 text-left font-normal">Provider</th>
              <th className="pb-1 text-left font-normal">Model</th>
              <th className="pb-1 text-left font-normal">Lane</th>
              <th className="w-1/3 pb-1 text-right font-normal">TTFT</th>
            </tr>
          </thead>
          <tbody>
            {warm.map((w) => (
              <tr
                key={w.provider}
                title={`Measured ${new Date(w.measuredAt).toLocaleTimeString()}`}
              >
                <td className="py-0.5 text-fg">{w.label}</td>
                <td className="truncate py-0.5 text-muted">{w.model}</td>
                <td className="py-0.5 text-muted">{w.lane ?? '–'}</td>
                <td className="py-0.5">
                  <span className="flex items-center justify-end gap-2 tabular-nums">
                    <span className="h-1.5 flex-1 rounded-pill bg-glass-strong">
                      <span
                        className="block h-full rounded-pill bg-accent"
                        style={{ width: `${(w.ttftMs / max) * 100}%` }}
                      />
                    </span>
                    <span className="w-16 text-right text-fg">{ms(w.ttftMs)}</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  )
}

export function LatencyDiagnostics() {
  const [data, setData] = useState<LatencyDiagnosticsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [measuring, setMeasuring] = useState(false)
  const load = (channel: 'diagnostics:latency' | 'diagnostics:measureProviders') =>
    bridge()
      .invoke(channel)
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((e: unknown) => setError(errorText(e)))
  const refresh = () => void load('diagnostics:latency')
  const measure = () => {
    setMeasuring(true)
    void load('diagnostics:measureProviders').finally(() => setMeasuring(false))
  }
  useEffect(() => {
    void bridge()
      .invoke('diagnostics:latency')
      .then(setData)
      .catch((e: unknown) => setError(errorText(e)))
  }, [])
  return (
    <div className="flex flex-col gap-3">
      {error && <p className="text-label text-danger">{error}</p>}
      {data && data.answers === 0 ? (
        <p className="rounded-card border border-dashed border-glass-border px-4 py-6 text-center text-label text-muted">
          No answers yet since CallPilot started. Answer a few questions in a session, then refresh.
        </p>
      ) : data ? (
        <div className="grid gap-3 md:grid-cols-2">
          <LatencyChart title="⚡ Speech end → first line on screen" values={data.badges} />
          <StageBars stages={data.stages} />
        </div>
      ) : null}
      {data && <WarmTable warm={data.warm} />}
      {data && data.tips.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="Tips">
          {data.tips.map((tip) => (
            <li
              key={tip}
              className="rounded-md border border-glass-border bg-glass px-3 py-2 text-label text-fg"
            >
              💡 {tip}
            </li>
          ))}
        </ul>
      )}
      <span className="flex items-center gap-2">
        <PillButton label="Refresh" onClick={refresh} />
        <PillButton
          label={measuring ? 'Measuring…' : 'Measure providers'}
          onClick={measure}
          disabled={measuring}
          title="Sends one tiny request to each provider with a key and times its first token"
        />
        {measuring && <Spinner size={12} />}
      </span>
    </div>
  )
}

// --- Profiles & Voice ---------------------------------------------------------------------

export function VoiceProfileSummary() {
  const [p, setP] = useState<VoiceProfileView | null>(null)
  useEffect(() => {
    void bridge()
      .invoke('voice:profile')
      .then(setP)
      .catch(() => {})
  }, [])
  if (!p) return <Spinner size={14} />
  return (
    <div className="flex flex-col gap-2">
      <p className="text-label text-fg">
        <span className="text-success">👍 {p.liked}</span> ·{' '}
        <span className="text-danger">👎 {p.disliked}</span>
        <span className="text-muted">
          {' '}
          rated answers shape future answers (rate them in the overlay).
        </span>
      </p>
      {p.learned ? (
        <div className="rounded-card border border-glass-border bg-glass-strong px-3 py-2 text-label">
          <p className="font-medium text-fg">Learned preferences</p>
          <ul className="mt-1 flex flex-col gap-0.5 text-muted">
            <li>
              Length:{' '}
              {p.learned.length === 'as-is'
                ? 'as set'
                : p.learned.length === 'shorter'
                  ? 'a bit shorter'
                  : 'a bit fuller'}
            </li>
            {p.learned.tone && <li>Tone: {p.learned.tone}</li>}
            {p.learned.use.length > 0 && <li>Use: {p.learned.use.join(', ')}</li>}
            {p.learned.avoid.length > 0 && <li>Avoid: {p.learned.avoid.join(', ')}</li>}
          </ul>
          <p className="mt-1 text-subtle">
            From {p.learned.basedOn} ratings · next update after {p.untilNext} more
          </p>
        </div>
      ) : (
        <p className="text-label text-subtle">
          No learned preferences yet: {p.untilNext} more ratings (👍 / 👎, Shorter / Expand or
          Report edits) until the first summary.
        </p>
      )}
      {p.recent.length > 0 && (
        <ul className="flex flex-col gap-1">
          {p.recent.map((r) => (
            <li key={r.at} className="truncate text-label text-muted">
              {r.rating === 1 ? '👍' : '👎'} {r.question}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Editable phrase chips (Enter adds, × removes). */
export function PhraseList({
  value,
  onChange,
  placeholder
}: {
  value: string[]
  onChange: (next: string[]) => void
  placeholder: string
}) {
  const [draft, setDraft] = useState('')
  const add = () => {
    const t = draft.trim()
    if (t && !value.includes(t) && value.length < 50) onChange([...value, t.slice(0, 200)])
    setDraft('')
  }
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <Chip key={v} onRemove={() => onChange(value.filter((x) => x !== v))}>
              {v}
            </Chip>
          ))}
        </div>
      )}
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            add()
          }
        }}
        onBlur={add}
        placeholder={placeholder}
        aria-label={placeholder}
        className="cp-focus h-8 w-full max-w-md rounded-control border border-glass-border bg-glass-strong px-3 text-label text-fg placeholder:text-subtle"
      />
    </div>
  )
}

// --- Privacy / Advanced -------------------------------------------------------------------

/** A USD amount saved on blur / Enter (give it key={value} so outside changes reset it). */
export function UsdField({ value, onChange }: { value: number; onChange: (usd: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  const commit = () => {
    const usd = Math.max(0, Math.min(1000, Math.round((Number(draft) || 0) * 100) / 100))
    setDraft(String(usd))
    if (usd !== value) onChange(usd)
  }
  return (
    <span className="inline-flex items-center gap-2 text-label text-muted">
      $
      <input
        type="number"
        min={0}
        max={1000}
        step={0.5}
        value={draft}
        aria-label="Warn when a session’s AI cost passes (USD, 0 = off)"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        className="cp-focus h-8 w-20 rounded-control border border-glass-border bg-glass-strong px-2.5 text-label text-fg tabular-nums"
      />
      {value === 0 && <span className="text-subtle">(off)</span>}
    </span>
  )
}

/** Days input saved on blur / Enter (give it key={value} so outside changes reset it). */
export function DaysField({
  value,
  onChange
}: {
  value: number
  onChange: (days: number) => void
}) {
  const [draft, setDraft] = useState(String(value))
  const commit = () => {
    const days = Math.max(0, Math.min(3650, Math.round(Number(draft) || 0)))
    setDraft(String(days))
    if (days !== value) onChange(days)
  }
  return (
    <span className="inline-flex items-center gap-2 text-label text-muted">
      <input
        type="number"
        min={0}
        max={3650}
        value={draft}
        aria-label="Days to keep sessions (0 keeps them)"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        className="cp-focus h-8 w-20 rounded-control border border-glass-border bg-glass-strong px-2.5 text-label text-fg tabular-nums"
      />
      days {value === 0 && <span className="text-subtle">(keep forever)</span>}
    </span>
  )
}
