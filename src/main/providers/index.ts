/** The live provider registry and health monitor (started and stopped with listening). */
import { BrowserWindow, net } from 'electron'
import { IpcChannels } from '@shared/ipc'
import type { KeyProvider } from '@shared/keys'
import type { ProvidersState } from '@shared/providers'
import { sendEvent } from '../ipc/events'
import { getApiKey, getKeyStatus, testKey } from '../keys'
import { HealthMonitor } from './health'
import { PROVIDER_REGISTRY } from './registry'

export { PROVIDER_REGISTRY, providerEntry, providersFor } from './registry'

/**
 * Perplexity has no free endpoint (every Agent API call is billed), so its health ping only
 * checks that the API answers and doesn't reject the key: no search runs.
 */
async function pingPerplexity(): Promise<{ ok: boolean; message: string }> {
  const key = getApiKey('perplexity')
  if (!key) return { ok: false, message: 'No key saved.' }
  let status: number
  try {
    const response = await net.fetch('https://api.perplexity.ai/v1/agent', {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000)
    })
    status = response.status
  } catch {
    return { ok: false, message: "Couldn't reach Perplexity." }
  }
  if (status === 401 || status === 403) return { ok: false, message: 'Invalid API key.' }
  if (status === 429) return { ok: true, message: 'Reachable (rate limited right now).' }
  if (status >= 500)
    return { ok: false, message: `Perplexity is having problems (HTTP ${status}).` }
  return { ok: true, message: 'Reachable.' }
}

function hasKey(id: KeyProvider): boolean {
  try {
    return getKeyStatus(id).hasKey
  } catch {
    return false
  }
}

const monitor = new HealthMonitor({
  hasKey,
  ping: (id) => (id === 'perplexity' ? pingPerplexity() : testKey(id)),
  onChange: () => {
    const state = providersState()
    for (const win of BrowserWindow.getAllWindows()) {
      sendEvent(win.webContents, IpcChannels.events.ProvidersHealthChanged, state)
    }
  }
})

export function providersState(): ProvidersState {
  return {
    providers: PROVIDER_REGISTRY.map((p) => ({
      ...p,
      configured: hasKey(p.id),
      health: monitor.healthOf(p.id)
    })),
    monitoring: monitor.monitoring
  }
}

/** Starts pinging configured providers every 60 s (while a session is listening). */
export function startHealthMonitor(): void {
  monitor.start()
}

export function stopHealthMonitor(): void {
  monitor.stop()
}

/** Settings: check every configured provider now. */
export async function checkProvidersNow(): Promise<ProvidersState> {
  await monitor.checkAll()
  return providersState()
}
