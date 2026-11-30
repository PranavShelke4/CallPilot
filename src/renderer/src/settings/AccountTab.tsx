import { useEffect, useState } from 'react'
import type { AccountResponse, CheckoutBody, CloudState } from '@shared/cloud'
import type { AppSettings, AppSettingsPatch } from '@shared/types'
import { bridge } from '../lib/bridge'

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

const card = 'max-w-lg rounded-xl border border-neutral-200 bg-white p-5'
const button =
  'rounded-md border border-neutral-300 px-3 py-1 text-xs font-medium hover:bg-neutral-100 disabled:opacity-50'
const PLAN_LABEL: Record<string, string> = {
  none: 'No plan',
  trial: 'Free trial',
  monthly: 'Monthly',
  yearly: 'Yearly',
  credits: 'Credits'
}

/** India pays with Razorpay (UPI, cards); everyone else with Stripe. */
function defaultGateway(): CheckoutBody['gateway'] {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return /-IN\b/.test(locale) || zone === 'Asia/Kolkata' || zone === 'Asia/Calcutta'
    ? 'razorpay'
    : 'stripe'
}

/** Settings > Account: own keys vs CallPilot cloud, sign-in, plan, usage and upgrades. */
export function AccountTab({
  settings,
  update
}: {
  settings: AppSettings | null
  update: (patch: AppSettingsPatch) => Promise<void>
}) {
  const [state, setState] = useState<CloudState | null>(null)
  const [account, setAccount] = useState<AccountResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [gateway, setGateway] = useState<CheckoutBody['gateway']>(defaultGateway)
  const [quantity, setQuantity] = useState(1)
  const [url, setUrl] = useState(settings?.cloudUrl ?? '')
  const [shownUrl, setShownUrl] = useState(settings?.cloudUrl ?? '')
  if ((settings?.cloudUrl ?? '') !== shownUrl) {
    setShownUrl(settings?.cloudUrl ?? '')
    setUrl(settings?.cloudUrl ?? '')
  }

  useEffect(() => {
    void bridge()
      .invoke('cloud:getState')
      .then(setState)
      .catch(() => {})
    return bridge().on('cloud:state', setState)
  }, [])

  const signedIn = state?.signedIn ?? false
  const cloudMode = settings?.cloudMode === 'cloud'
  useEffect(() => {
    if (!cloudMode || !signedIn) return
    void bridge()
      .invoke('cloud:account')
      .then((a) => {
        setAccount(a)
        setError(null)
      })
      .catch((e: unknown) => setError(message(e)))
  }, [cloudMode, signedIn])

  const run = async (call: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await call()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  const credits = state?.credits ?? account?.credits ?? null
  const usage = account?.usage ?? []
  const maxMinutes = Math.max(1, ...usage.map((u) => u.audioMinutes))
  const price = (product: string) => {
    const p = account?.prices.find((x) => x.product === product)
    return p ? (gateway === 'razorpay' ? p.razorpay : p.stripe) : ''
  }

  return (
    <div className="space-y-4">
      <section className={card}>
        <h2 className="text-sm font-semibold text-neutral-700">How CallPilot connects</h2>
        {(['own-keys', 'cloud'] as const).map((mode) => (
          <label key={mode} className="mt-3 flex items-start gap-3 text-sm">
            <input
              type="radio"
              name="cloud-mode"
              className="mt-1 accent-neutral-900"
              checked={(settings?.cloudMode ?? 'own-keys') === mode}
              disabled={!settings}
              onChange={() => void update({ cloudMode: mode })}
            />
            <span>
              <span className="font-medium">
                {mode === 'own-keys' ? 'Use my own API keys' : 'Use CallPilot cloud (account)'}
              </span>
              <span className="mt-0.5 block text-xs text-neutral-500">
                {mode === 'own-keys'
                  ? 'Your keys (Settings > API keys) talk to the providers directly. You pay the providers.'
                  : 'Sign in; answers, transcription and document search go through CallPilot cloud. No API keys needed: you pay with a plan or credits.'}
              </span>
            </span>
          </label>
        ))}
        {cloudMode && (
          <div className="mt-4 text-sm">
            <label htmlFor="cloud-url" className="font-medium">
              Server
            </label>
            <input
              id="cloud-url"
              className="mt-1 w-full rounded-md border border-neutral-300 px-2 py-1 text-sm"
              placeholder="https://api.your-callpilot-server.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onBlur={() =>
                url.trim() !== (settings?.cloudUrl ?? '') &&
                void run(() => update({ cloudUrl: url.trim() }))
              }
            />
          </div>
        )}
      </section>

      {cloudMode && (
        <section className={card}>
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-neutral-700">Account</h2>
            {signedIn ? (
              <span className="flex items-center gap-2 text-xs text-neutral-500">
                {state?.email}
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => void run(() => bridge().invoke('cloud:signOut'))}
                >
                  Sign out
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="rounded-md bg-neutral-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
                disabled={busy || !settings?.cloudUrl}
                onClick={() => void run(() => bridge().invoke('cloud:signIn'))}
              >
                Sign in
              </button>
            )}
          </div>
          {!signedIn && (
            <p className="mt-2 text-xs text-neutral-500">
              Opens your browser: sign in with an email code or Google, and you're sent back here.
            </p>
          )}

          {signedIn && credits && (
            <>
              <div className="mt-4 grid grid-cols-3 gap-3 text-center">
                <div className="rounded-lg bg-neutral-50 p-3">
                  <div className="text-xs text-neutral-500">Plan</div>
                  <div className="font-semibold">{PLAN_LABEL[credits.plan] ?? credits.plan}</div>
                  {credits.planStatus === 'past_due' && (
                    <div className="text-xs text-amber-700">Payment due</div>
                  )}
                </div>
                <div className="rounded-lg bg-neutral-50 p-3">
                  <div className="text-xs text-neutral-500">Credits</div>
                  <div className="font-semibold">{credits.credits}</div>
                  <div className="text-[11px] text-neutral-500">60 min each</div>
                </div>
                <div className="rounded-lg bg-neutral-50 p-3">
                  <div className="text-xs text-neutral-500">
                    {credits.periodMinutesLeft !== null ? 'Minutes this month' : 'Trial sessions'}
                  </div>
                  <div className="font-semibold">
                    {credits.periodMinutesLeft !== null
                      ? Math.floor(credits.periodMinutesLeft)
                      : `${credits.trialSessionsLeft} left`}
                  </div>
                  {credits.periodEndsAt && (
                    <div className="text-[11px] text-neutral-500">
                      renews {new Date(credits.periodEndsAt).toLocaleDateString()}
                    </div>
                  )}
                </div>
              </div>
              <label className="mt-4 flex items-start justify-between gap-6 text-sm">
                <span>
                  Auto-extend
                  <span className="mt-0.5 block text-xs text-neutral-500">
                    When a session's time runs out, use one more credit for 60 minutes instead of
                    stopping.
                  </span>
                </span>
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 accent-neutral-900"
                  checked={credits.autoExtend}
                  disabled={busy}
                  onChange={(e) =>
                    void run(() =>
                      bridge().invoke('cloud:setAutoExtend', { enabled: e.target.checked })
                    )
                  }
                />
              </label>
            </>
          )}
          {state?.error && <p className="mt-2 text-xs text-amber-700">{state.error}</p>}
          {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
        </section>
      )}

      {cloudMode && signedIn && (
        <section className={card}>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-neutral-700">Upgrade</h2>
            <select
              className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs"
              value={gateway}
              onChange={(e) => setGateway(e.target.value as CheckoutBody['gateway'])}
            >
              <option value="razorpay">India: UPI and cards (Razorpay)</option>
              <option value="stripe">International: cards (Stripe)</option>
            </select>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-3 text-sm">
            {(['monthly', 'yearly'] as const).map((product) => (
              <button
                key={product}
                type="button"
                disabled={busy}
                className="rounded-lg border border-neutral-300 p-3 text-left hover:bg-neutral-50 disabled:opacity-50"
                onClick={() =>
                  void run(() => bridge().invoke('cloud:checkout', { product, gateway }))
                }
              >
                <div className="font-semibold">{product === 'monthly' ? 'Monthly' : 'Yearly'}</div>
                <div className="text-xs text-neutral-500">{price(product)}</div>
              </button>
            ))}
            <div className="rounded-lg border border-neutral-300 p-3">
              <div className="font-semibold">Credits</div>
              <div className="text-xs text-neutral-500">{price('credits')} each</div>
              <div className="mt-2 flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={quantity}
                  onChange={(e) =>
                    setQuantity(Math.max(1, Math.min(100, Number(e.target.value) || 1)))
                  }
                  className="w-14 rounded border border-neutral-300 px-1 py-0.5 text-xs"
                />
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      bridge().invoke('cloud:checkout', { product: 'credits', quantity, gateway })
                    )
                  }
                >
                  Buy
                </button>
              </div>
            </div>
          </div>
          <p className="mt-2 text-xs text-neutral-500">
            Checkout opens in your browser; your account updates here once the payment goes through.
          </p>

          <h3 className="mt-5 text-sm font-medium">Usage, last 30 days</h3>
          {usage.length === 0 ? (
            <p className="mt-1 text-xs text-neutral-500">No usage yet.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-xs">
              {usage.map((u) => (
                <li key={u.day} className="flex items-center gap-2">
                  <span className="w-20 text-neutral-500 tabular-nums">{u.day.slice(5)}</span>
                  <span
                    className="h-2 rounded bg-sky-500"
                    style={{ width: `${Math.max(2, (u.audioMinutes / maxMinutes) * 160)}px` }}
                  />
                  <span className="tabular-nums">{Math.round(u.audioMinutes)} min</span>
                  <span className="text-neutral-400 tabular-nums">
                    · {Math.round(u.tokens / 1000)}k tokens
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
