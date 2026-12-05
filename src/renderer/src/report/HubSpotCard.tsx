/** Sales sessions: sync the report to HubSpot (a note and tasks on the contact and/or deal). */
import { useEffect, useState } from 'react'
import type { HubSpotSyncInfo } from '@shared/report'
import { Card, PillButton } from '@ui'
import { bridge } from '../lib/bridge'
import { errorText } from './useReport'

const INPUT =
  'cp-focus h-9 w-full rounded-control border border-glass-border bg-glass-strong px-3 text-body text-fg placeholder:text-subtle'

export function HubSpotCard({
  sessionId,
  synced,
  ready
}: {
  sessionId: string
  synced: HubSpotSyncInfo | null
  /** The report exists (it's what gets synced). */
  ready: boolean
}) {
  const [hasToken, setHasToken] = useState<boolean | null>(null)
  const [email, setEmail] = useState('')
  const [dealId, setDealId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<HubSpotSyncInfo | null>(null)
  const info = done ?? synced

  useEffect(() => {
    void bridge()
      .invoke('keys:has', { provider: 'hubspot' })
      .then((s) => setHasToken(s.hasKey))
      .catch(() => setHasToken(false))
  }, [])

  const sync = (force: boolean) => {
    setBusy(true)
    setError(null)
    bridge()
      .invoke('report:hubspotSync', { id: sessionId, email, dealId, force })
      .then(setDone)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false))
  }

  return (
    <Card
      title="HubSpot"
      description="Optional: add the recap as a note, and each action item as a task, on the contact or deal."
    >
      {hasToken === false ? (
        <p className="text-body text-muted">
          Add a HubSpot private-app token in Settings › API keys to sync sales calls.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {info && (
            <p className="text-body text-success">
              Synced {new Date(info.syncedAt).toLocaleString()}: a note
              {info.taskIds.length
                ? ` and ${info.taskIds.length} task${info.taskIds.length === 1 ? '' : 's'}`
                : ''}
              {info.dealId ? ` on deal ${info.dealId}` : ''}
              {info.contactId ? `${info.dealId ? ' and' : ' on'} the contact` : ''}.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-label font-medium text-muted">
              Contact email
              <input
                className={INPUT}
                type="email"
                value={email}
                maxLength={254}
                placeholder="name@company.com"
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-label font-medium text-muted">
              Deal ID (optional)
              <input
                className={INPUT}
                inputMode="numeric"
                value={dealId}
                maxLength={20}
                placeholder="From the deal’s URL"
                onChange={(e) => setDealId(e.target.value)}
              />
            </label>
          </div>
          {error && <p className="text-label text-danger">{error}</p>}
          <div>
            <PillButton
              label={info ? 'Sync again' : 'Sync to HubSpot'}
              variant={info ? 'glass' : 'accent'}
              loading={busy}
              disabled={!ready || hasToken !== true || (!email.trim() && !dealId.trim())}
              title={info ? 'Adds another note and tasks' : undefined}
              onClick={() => sync(!!info)}
            />
          </div>
        </div>
      )}
    </Card>
  )
}
