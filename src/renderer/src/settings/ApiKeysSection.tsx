import { useEffect, useState, type FormEvent } from 'react'
import {
  KEY_PROVIDERS,
  PROVIDER_INFO,
  type KeyProvider,
  type KeyStatus,
  type KeyTestResult
} from '@shared/keys'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

function StatusDot({ test, testing }: { test: KeyTestResult | null; testing: boolean }) {
  if (testing) return <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-neutral-400" />
  if (!test) return <span className="h-2.5 w-2.5 rounded-full bg-neutral-300" title="Not tested" />
  return (
    <span
      className={`h-2.5 w-2.5 rounded-full ${test.ok ? 'bg-emerald-500' : 'bg-red-500'}`}
      title={test.ok ? 'Key works' : 'Key failed'}
    />
  )
}

/**
 * One provider. The key is typed here and sent to main once (keys:set); after that the
 * renderer only ever sees the masked hint. The input is cleared as soon as it's saved.
 */
function ProviderKey({ provider }: { provider: KeyProvider }) {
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
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(null)
    }
  }

  const hasKey = status?.hasKey ?? false
  const showForm = editing || (status !== null && !hasKey)

  return (
    <li className="py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">{info.label}</span>
            <span className="text-xs text-neutral-400">{info.purpose}</span>
          </div>
          {hasKey && !editing && (
            <div className="mt-1 flex items-center gap-2 text-xs">
              <StatusDot test={test} testing={busy === 'test'} />
              <code className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-neutral-700">
                {status?.masked}
              </code>
              {test && (
                <span className={test.ok ? 'text-emerald-700' : 'text-red-700'}>
                  {test.message}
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
              className="rounded-md border border-neutral-300 px-2.5 py-1 text-xs font-medium hover:bg-neutral-100 disabled:opacity-50"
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
              className="rounded-md border border-neutral-300 px-2.5 py-1 text-xs hover:bg-neutral-100 disabled:opacity-50"
            >
              Replace
            </button>
            {confirmDelete ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void remove()}
                onBlur={() => setConfirmDelete(false)}
                className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                Confirm remove
              </button>
            ) : (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setConfirmDelete(true)}
                className="rounded-md px-2.5 py-1 text-xs text-neutral-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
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
            className="min-w-0 flex-1 rounded-md border border-neutral-300 px-2.5 py-1.5 font-mono text-xs focus:border-neutral-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy !== null || draft.trim() === ''}
            className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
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
              className="rounded-md px-2 py-1.5 text-xs text-neutral-500 hover:bg-neutral-100"
            >
              Cancel
            </button>
          )}
        </form>
      )}
      {showForm && (
        <p className="mt-1 text-[11px] text-neutral-400">
          Get a key at <span className="font-mono">{info.consoleUrl.replace('https://', '')}</span>
        </p>
      )}
      {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
    </li>
  )
}

export function ApiKeysSection() {
  return (
    <section className="max-w-2xl rounded-xl border border-neutral-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-neutral-700">API keys</h2>
      <p className="mt-1 text-xs text-neutral-500">
        Keys are encrypted with Windows (DPAPI) and stored only on this computer, readable only by
        your Windows account. CallPilot never shows a saved key again. Test sends one free request
        to the provider.
      </p>
      <ul className="mt-2 divide-y divide-neutral-100">
        {KEY_PROVIDERS.map((provider) => (
          <ProviderKey key={provider} provider={provider} />
        ))}
      </ul>
    </section>
  )
}
