/**
 * Encrypted API key storage.
 *
 * Keys are encrypted with Electron safeStorage (DPAPI on Windows, Keychain on macOS,
 * libsecret/kwallet on Linux) and written to their own file, keys.json in the userData
 * folder, never to electron-store. Decryption happens only here, in the main process,
 * through getApiKey(). Nothing in this module logs a key or puts one in an error.
 *
 * If the OS can't encrypt (no keyring on Linux, for example), saving fails. There is
 * no plaintext fallback.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, safeStorage } from 'electron'
import { z } from 'zod'
import {
  KEY_PROVIDERS,
  maskKey,
  validateKeyFormat,
  type KeyProvider,
  type KeyStatus
} from '@shared/keys'
import { createLogger } from '../logger'

const log = createLogger('keys')

/** User-facing error. Its message is safe to show and never contains a key. */
export class KeyStorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyStorageError'
  }
}

const entrySchema = z.object({
  /** safeStorage ciphertext, base64. */
  encrypted: z.string().min(1),
  masked: z.string(),
  updatedAt: z.string()
})

const fileSchema = z.object({
  version: z.literal(1),
  keys: z.partialRecord(z.enum(KEY_PROVIDERS), entrySchema)
})

type KeyFile = z.infer<typeof fileSchema>

export function keyFilePath(): string {
  return join(app.getPath('userData'), 'keys.json')
}

function emptyFile(): KeyFile {
  return { version: 1, keys: {} }
}

function readKeyFile(): KeyFile {
  const path = keyFilePath()
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    return emptyFile() // no keys saved yet
  }
  try {
    return fileSchema.parse(JSON.parse(raw))
  } catch {
    // Keep the unreadable file for inspection instead of silently overwriting it.
    const backup = `${path}.corrupt-${Date.now()}`
    try {
      renameSync(path, backup)
    } catch {
      // Ignore: we'll start with an empty file either way.
    }
    log.warn(`keys.json was unreadable; moved it to ${backup} and started empty`)
    return emptyFile()
  }
}

/** Atomic write (temp file + rename) so a crash can't leave a half-written file. */
function writeKeyFile(file: KeyFile): void {
  const path = keyFilePath()
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, path)
}

function assertEncryptionAvailable(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new KeyStorageError(
      "Secure storage isn't available on this system, so API keys can't be saved."
    )
  }
  // On Linux without a keyring, Chromium falls back to a hardcoded password: not secure.
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
    throw new KeyStorageError(
      'No system keyring (GNOME Keyring or KWallet) found, so API keys cannot be stored securely.'
    )
  }
}

function statusOf(provider: KeyProvider, file: KeyFile): KeyStatus {
  const entry = file.keys[provider]
  return {
    provider,
    hasKey: entry !== undefined,
    masked: entry?.masked ?? null,
    updatedAt: entry?.updatedAt ?? null
  }
}

export function getKeyStatus(provider: KeyProvider): KeyStatus {
  return statusOf(provider, readKeyFile())
}

export function setKey(provider: KeyProvider, rawKey: string): KeyStatus {
  const key = rawKey.trim()
  const formatError = validateKeyFormat(key)
  if (formatError) throw new KeyStorageError(formatError)
  assertEncryptionAvailable()

  const file = readKeyFile()
  file.keys[provider] = {
    encrypted: safeStorage.encryptString(key).toString('base64'),
    masked: maskKey(key),
    updatedAt: new Date().toISOString()
  }
  writeKeyFile(file)
  log.info(`Saved ${provider} key`)
  return statusOf(provider, file)
}

export function deleteKey(provider: KeyProvider): KeyStatus {
  const file = readKeyFile()
  if (file.keys[provider]) {
    delete file.keys[provider]
    if (Object.keys(file.keys).length === 0) rmSync(keyFilePath(), { force: true })
    else writeKeyFile(file)
    log.info(`Deleted ${provider} key`)
  }
  return statusOf(provider, file)
}

/**
 * Decrypts and returns a key, or null if none is saved. Main process only: never
 * send the result over IPC.
 */
export function getApiKey(provider: KeyProvider): string | null {
  const entry = readKeyFile().keys[provider]
  if (!entry) return null
  try {
    return safeStorage.decryptString(Buffer.from(entry.encrypted, 'base64'))
  } catch {
    log.warn(`Could not decrypt the saved ${provider} key`)
    throw new KeyStorageError(
      'The saved key could not be decrypted (it may have been saved by another Windows ' +
        'user or on another computer). Enter it again.'
    )
  }
}
