import { useEffect, useState, type FormEvent } from 'react'
import {
  KEY_PROVIDERS,
  PROVIDER_INFO,
  type KeyProvider,
  type KeyStatus,
  type KeyTestResult
} from '@shared/keys'
import type { HealthStatus, ProviderEntry, ProviderHealth, ProvidersState } from '@shared/providers'
import { bridge } from '../lib/bridge'
import { notifySaved } from './saved'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

function StatusDot({ test, testing }: { test: KeyTestResult | null; testing: boolean }) {
  if (testing) return <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-subtle" />
  if (!test) return <span className="h-2.5 w-2.5 rounded-full bg-keycap" title="Not tested" />
  return (
    <span
      className={`h-2.5 w-2.5 rounded-full ${test.ok ? 'bg-success' : 'bg-danger'}`}
      title={test.ok ? 'Key works' : 'Key failed'}
    />
  )
}

/**
 * One provider. The key is typed here and sent to main once (keys:set); after that the
 * renderer only ever sees the masked hint. The input is cleared as soon as it's saved.
 */
const HEALTH_DOT: Record<HealthStatus, string> = {
  green: 'bg-success',
  amber: 'bg-warning',
  red: 'bg-danger',
  unknown: 'bg-keycap'
}
const HEALTH_LABEL: Record<HealthStatus, string> = {
  green: 'Healthy',
  amber: 'Slow',
  red: 'Down',
  unknown: 'Not checked'
}

/** The registry and live health (updates every 60 s while a session is listening). */
function useProviders(): [ProvidersState | null, () => Promise<void>, boolean] {
  const [state, setState] = useState<ProvidersState | null>(null)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    void bridge()
      .invoke('providers:list')
      .then(setState)
      .catch(() => {})
    return bridge().on('providers:healthChanged', setState)
  }, [])
  const check = async () => {
    setChecking(true)
    try {
      setState(await bridge().invoke('providers:check'))
    } finally {
      setChecking(false)
    }
  }
  return [state, check, checking]
}

function HealthBadge({ health }: { health: ProviderHealth }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-muted"
      title={`${health.message}${health.checkedAt ? ` · checked ${new Date(health.checkedAt).toLocaleTimeString()}` : ''}`}
    >
      <span className={`h-2 w-2 rounded-full ${HEALTH_DOT[health.status]}`} />
      {HEALTH_LABEL[health.status]}
      {health.latencyMs !== null && (
        <span className="text-subtle tabular-nums">{health.latencyMs.toLocaleString()} ms</span>
      )}
    </span>
  )
}

const KIND_LABEL = { stt: 'Speech-to-text', llm: 'Answers', search: 'Web search' } as const

function Capabilities({ entry }: { entry: ProviderEntry }) {
  const tags = [
    ...entry.kinds.map((k) => KIND_LABEL[k]),
    ...(entry.capabilities.streaming ? ['Streaming'] : []),
    ...(entry.capabilities.vision ? ['Vision'] : []),
    entry.capabilities.languages === 'all'
      ? 'All languages'
      : `${entry.capabilities.languages.length} languages`
  ]
  const models = entry.models.map((m) => m.label).join(', ')
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1" title={`Models: ${models}`}>
      {tags.map((t) => (
        <span
          key={t}
          className="rounded-pill border border-glass-border px-1.5 py-px text-[11px] text-muted"
        >
          {t}
        </span>
      ))}
    </div>
  )
}

function ProviderKey({
  provider,
  entry,
  health
}: {
  provider: KeyProvider
  entry?: ProviderEntry | undefined
  health?: ProviderHealth | undefined
}) {
  const info = PROVIDER_INFO[provider]
  const [status, setStatus] = useState<KeyStatus | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | 'delete' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [test, setTest] = useState<KeyTestResult | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    void bridge()
      .invoke('keys:has', { provider })
      .then(setStatus)
      .catch((e: unknown) => setError(message(e)))
  }, [provider])

  const runTest = async () => {
    setBusy('test')
    setError(null)
    try {
      setTest(await bridge().invoke('keys:test', { provider }))
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(null)
    }
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    const key = draft.trim()
    if (!key) return
    setBusy('save')
    setError(null)
    try {
      setStatus(await bridge().invoke('keys:set', { provider, key }))
      setDraft('')
      setEditing(false)
      setTest(null)
      notifySaved()
    } catch (e) {
      setError(message(e))
      setBusy(null)
      return
    }
    setBusy(null)
    void runTest() // check the new key straight away
  }

  const remove = async () => {
    setBusy('delete')
    setError(null)
    try {
      setStatus(await bridge().invoke('keys:delete', { provider }))
      setTest(null)
      setConfirmDelete(false)
      notifySaved('Removed')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(null)
    }
  }

  const hasKey = status?.hasKey ?? false
  // The health monitor's result (header badge) stands in for a test until Test is pressed.
  const checked = !!health && health.status !== 'unknown'
  const showForm = editing || (status !== null && !hasKey)

  return (
    <li className="py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">{info.label}</span>
            <span className="text-xs text-subtle">{info.purpose}</span>
            {hasKey && health && <HealthBadge health={health} />}
          </div>
          {entry && <Capabilities entry={entry} />}
          {hasKey && !editing && (
            <div className="mt-1 flex items-center gap-2 text-xs">
              {(test || busy === 'test' || !checked) && (
                <StatusDot test={test} testing={busy === 'test'} />
              )}
              <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-fg">
                {status?.masked}
              </code>
              {(test || busy === 'test' || !checked) && (
                <span className={test ? (test.ok ? 'text-success' : 'text-danger') : 'text-subtle'}>
                  {busy === 'test'
                    ? 'Testing…'
                    : test
                      ? `${test.ok ? 'Healthy' : 'Failing'}: ${test.message}`
                      : 'Not tested'}
                </span>
              )}
              {test?.latencyMs !== undefined && (
                <span className="text-subtle tabular-nums" title="Round trip of the test request">
                  {test.latencyMs.toLocaleString()} ms
                </span>
              )}
            </div>
          )}
        </div>

        {hasKey && !editing && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runTest()}
              className="rounded-md border border-glass-border px-2.5 py-1 text-xs font-medium hover:bg-hover disabled:opacity-50"
            >
              {busy === 'test' ? 'Testing…' : 'Test'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setEditing(true)
                setConfirmDelete(false)
              }}
              className="rounded-md border border-glass-border px-2.5 py-1 text-xs hover:bg-hover disabled:opacity-50"
            >
              Replace
            </button>
            {confirmDelete ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void remove()}
                onBlur={() => setConfirmDelete(false)}
                className="rounded-md bg-danger px-2.5 py-1 text-xs font-medium text-white hover:bg-danger-hover disabled:opacity-50"
              >
                Confirm remove
              </button>
            ) : (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmDelete(true)}
                className="rounded-md px-2.5 py-1 text-xs text-muted hover:bg-danger/10 hover:text-danger disabled:opacity-50"
              >
                Remove
              </button>
            )}
          </div>
        )}
      </div>

      {showForm && (
        <form onSubmit={(e) => void save(e)} className="mt-2 flex items-center gap-2">
          <input
            type="password"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={info.placeholder}
            aria-label={`${info.label} API key`}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-md border border-glass-border px-2.5 py-1.5 font-mono text-xs focus:border-subtle focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy !== null || draft.trim() === ''}
            className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent disabled:opacity-50"
          >
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
          {editing && (
            <button
              type="button"
              onClick={() => {
                setEditing(false)
                setDraft('')
                setError(null)
              }}
              className="rounded-md px-2 py-1.5 text-xs text-muted hover:bg-hover"
            >
              Cancel
            </button>
          )}
        </form>
      )}
      {showForm && (
        <p className="mt-1 text-[11px] text-subtle">
          Get a key at <span className="font-mono">{info.consoleUrl.replace('https://', '')}</span>
        </p>
      )}
      {error && <p className="mt-1.5 text-xs text-danger">{error}</p>}
    </li>
  )
}

export function ApiKeysSection() {
  const [providers, check, checking] = useProviders()
  return (
    <section className="rounded-card border border-glass-border bg-surface p-5">
      <h2 className="text-sm font-semibold text-fg">API keys</h2>
      <p className="mt-1 text-xs text-muted">
        Keys are encrypted with Windows (DPAPI) and stored only on this computer, readable only by
        your Windows account. CallPilot never shows a saved key again. Test sends one minimal
        request to the provider (free, except Perplexity: one 1-token search request).
      </p>
      <div className="mt-1 flex items-center justify-between gap-4 rounded-control bg-glass px-3 py-2 text-xs text-muted">
        <span>
          {providers?.monitoring
            ? 'Health is checked every 60 s while a session is listening.'
            : 'Health is checked every 60 s during a session. Green: fine · Amber: slow or rate limited · Red: failing.'}
        </span>
        <button
          type="button"
          disabled={checking}
          onClick={() => void check()}
          className="shrink-0 rounded-md border border-glass-border px-2.5 py-1 text-xs font-medium text-fg hover:bg-hover disabled:opacity-50"
        >
          {checking ? 'Checking…' : 'Check all now'}
        </button>
      </div>
      <ul className="mt-2 divide-y divide-glass-border">
        {KEY_PROVIDERS.map((provider) => (
          <ProviderKey
            key={provider}
            provider={provider}
            entry={providers?.providers.find((p) => p.id === provider)}
            health={providers?.providers.find((p) => p.id === provider)?.health}
          />
        ))}
      </ul>
    </section>
  )
}
