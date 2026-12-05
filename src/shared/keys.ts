/**
 * API key providers and the non-secret data the renderer may see about them.
 * The keys themselves never leave the main process.
 */

export const KEY_PROVIDERS = [
  'openai',
  'anthropic',
  'gemini',
  'deepgram',
  'assemblyai',
  'speechmatics',
  'groq',
  'cerebras',
  'perplexity',
  'mongodb',
  'hubspot'
] as const
export type KeyProvider = (typeof KEY_PROVIDERS)[number]

export const PROVIDER_INFO: Record<
  KeyProvider,
  { label: string; purpose: string; placeholder: string; consoleUrl: string }
> = {
  openai: {
    label: 'OpenAI',
    purpose: 'Answers (GPT models)',
    placeholder: 'sk-...',
    consoleUrl: 'https://platform.openai.com/api-keys'
  },
  anthropic: {
    label: 'Anthropic',
    purpose: 'Answers (Claude models)',
    placeholder: 'sk-ant-...',
    consoleUrl: 'https://platform.claude.com/settings/keys'
  },
  gemini: {
    label: 'Google Gemini',
    purpose: 'Answers (Gemini models)',
    placeholder: 'AIza...',
    consoleUrl: 'https://aistudio.google.com/apikey'
  },
  deepgram: {
    label: 'Deepgram',
    purpose: 'Speech-to-text while listening',
    placeholder: '40-character key',
    consoleUrl: 'https://console.deepgram.com'
  },
  assemblyai: {
    label: 'AssemblyAI',
    purpose: 'Speech-to-text (alternative)',
    placeholder: '32-character key',
    consoleUrl: 'https://www.assemblyai.com/dashboard/api-keys'
  },
  speechmatics: {
    label: 'Speechmatics',
    purpose: 'Speech-to-text (alternative)',
    placeholder: 'API key',
    consoleUrl: 'https://portal.speechmatics.com/settings/api-keys'
  },
  groq: {
    label: 'Groq',
    purpose: 'Answers (fast open models)',
    placeholder: 'gsk_...',
    consoleUrl: 'https://console.groq.com/keys'
  },
  cerebras: {
    label: 'Cerebras',
    purpose: 'Answers (very fast open models)',
    placeholder: 'csk-...',
    consoleUrl: 'https://cloud.cerebras.ai'
  },
  perplexity: {
    label: 'Perplexity',
    purpose: 'Web search for answers',
    placeholder: 'pplx-...',
    consoleUrl: 'https://www.perplexity.ai/account/api/keys'
  },
  mongodb: {
    label: 'MongoDB',
    purpose: 'Session history (connection string, stored encrypted)',
    placeholder: 'mongodb+srv://user:password@cluster…',
    consoleUrl: 'https://cloud.mongodb.com'
  },
  hubspot: {
    label: 'HubSpot',
    purpose: 'Sync sales-call reports (private-app token)',
    placeholder: 'pat-...',
    consoleUrl: 'https://app.hubspot.com/private-apps'
  }
}

/** What the renderer learns about a stored key: whether it exists and a masked hint. */
export interface KeyStatus {
  provider: KeyProvider
  hasKey: boolean
  /** e.g. "sk-...abcd". Computed when the key is saved, so showing it needs no decryption. */
  masked: string | null
  updatedAt: string | null
}

export interface KeyTestResult {
  ok: boolean
  message: string
  testedAt: string
  /** How long the test request took (a latency ping to the provider), ms. */
  latencyMs?: number | undefined
}

export const MIN_KEY_LENGTH = 8
export const MAX_KEY_LENGTH = 512

/**
 * Masks a key for display: its prefix ("sk-", "sk-ant-" shows as "sk-") or first
 * 4 characters, then the last 4. Short keys show only their last 2.
 */
export function maskKey(key: string): string {
  if (key.length < 16) return `...${key.slice(-2)}`
  const prefix = /^[A-Za-z]{2,4}-/.exec(key)?.[0] ?? key.slice(0, 4)
  return `${prefix}...${key.slice(-4)}`
}

/** Returns an error message if `key` can't be a valid API key, or null if it looks fine. */
export function validateKeyFormat(key: string): string | null {
  if (key.length < MIN_KEY_LENGTH) return 'That key is too short.'
  if (key.length > MAX_KEY_LENGTH) return 'That key is too long.'
  // Printable ASCII only, no spaces: catches pasted quotes, line breaks and labels.
  if (!/^[\x21-\x7e]+$/.test(key)) return 'Keys cannot contain spaces or special characters.'
  return null
}
