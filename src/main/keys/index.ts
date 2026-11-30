import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import type { KeyProvider, KeyTestResult } from '@shared/keys'
import { createLogger } from '../logger'
import { getApiKey, KeyStorageError } from './keystore'
import { testApiKey, type TesterDeps } from './testers'

export { deleteKey, getApiKey, getKeyStatus, KeyStorageError, setKey } from './keystore'

const log = createLogger('keys')

const liveDeps: TesterDeps = {
  // Chromium's network stack: honours the system proxy, unlike Node's fetch.
  fetch: (url, init) => net.fetch(url, init),
  createAnthropic: (options) => new Anthropic(options),
  // Lazy: the driver only loads when a MongoDB connection string is tested.
  pingMongo: async (uri) => (await import('../db/mongo')).pingMongo(uri)
}

/** Verifies the saved key for `provider` with a minimal real API call. */
export async function testKey(provider: KeyProvider): Promise<KeyTestResult> {
  const testedAt = new Date().toISOString()
  let key: string | null
  try {
    key = getApiKey(provider)
  } catch (error) {
    return { ok: false, message: (error as KeyStorageError).message, testedAt }
  }
  if (!key) return { ok: false, message: 'No key saved.', testedAt }

  const outcome = await testApiKey(provider, key, liveDeps)
  log.info(`Tested ${provider} key: ${outcome.ok ? 'ok' : 'failed'} (${outcome.message})`)
  return { ...outcome, testedAt }
}
