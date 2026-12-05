/** Starts the CallPilot cloud server. */
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { useKeepAliveAgent } from './providers.js'
import { MemoryStore, type Store } from './store.js'
import { SupabaseStore } from './supabaseStore.js'

const config = loadConfig()
// Provider connections stay open between requests (see providers.ts).
useKeepAliveAgent()

let store: Store
if (config.SUPABASE_URL && config.SUPABASE_SERVICE_ROLE_KEY) {
  store = new SupabaseStore(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY)
} else {
  // Local development only (loadConfig refuses production without Supabase).
  console.warn('No Supabase configured: using an in-memory store (data is lost on restart).')
  store = new MemoryStore()
}

const app = await buildApp({ config, store })
await app.listen({ port: config.PORT, host: config.HOST })
