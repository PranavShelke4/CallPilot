import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// --- Mock Electron: a fake safeStorage and a temp userData folder ------------------

const mocks = vi.hoisted(() => {
  /** Reversible stand-in for DPAPI: XOR every byte, prefixed so we can spot tampering. */
  const xor = (buf: Buffer) => Buffer.from(buf.map((b) => b ^ 0x5a))
  const MAGIC = Buffer.from('MOCKENC:')
  return {
    userData: '',
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => true),
      getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
      encryptString: vi.fn((plain: string) =>
        Buffer.concat([MAGIC, xor(Buffer.from(plain, 'utf8'))])
      ),
      decryptString: vi.fn((cipher: Buffer) => {
        if (!cipher.subarray(0, MAGIC.length).equals(MAGIC)) {
          throw new Error(
            'Error while decrypting the ciphertext provided to safeStorage.decryptString.'
          )
        }
        return xor(cipher.subarray(MAGIC.length)).toString('utf8')
      })
    }
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  safeStorage: mocks.safeStorage
}))
vi.mock('../logger', () => ({ createLogger: () => mocks.log }))

const OPENAI_KEY = 'sk-proj-AbCdEf0123456789ZyXwVuTsRqPoNmLkJiHgFeDcBa-wxyz'
const ANTHROPIC_KEY = 'sk-ant-api03-SECRETSECRETSECRETSECRET-abcd'

async function load() {
  return import('./keystore')
}

function fileText(): string {
  return readFileSync(join(mocks.userData, 'keys.json'), 'utf8')
}

describe('keystore', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.safeStorage.isEncryptionAvailable.mockReturnValue(true)
    mocks.userData = mkdtempSync(join(tmpdir(), 'callpilot-keys-test-'))
  })

  afterEach(() => {
    rmSync(mocks.userData, { recursive: true, force: true })
  })

  it('reports no key before anything is saved', async () => {
    const { getKeyStatus } = await load()
    expect(getKeyStatus('openai')).toEqual({
      provider: 'openai',
      hasKey: false,
      masked: null,
      updatedAt: null
    })
  })

  it('saves a key encrypted and never writes the plaintext to disk', async () => {
    const { setKey } = await load()
    const status = setKey('openai', OPENAI_KEY)

    expect(status).toMatchObject({ provider: 'openai', hasKey: true, masked: 'sk-...wxyz' })
    expect(mocks.safeStorage.encryptString).toHaveBeenCalledWith(OPENAI_KEY)

    const text = fileText()
    expect(text).not.toContain(OPENAI_KEY)
    expect(text).not.toContain('AbCdEf0123456789')
    const saved = JSON.parse(text)
    expect(saved.version).toBe(1)
    expect(Buffer.from(saved.keys.openai.encrypted, 'base64').subarray(0, 8).toString()).toBe(
      'MOCKENC:'
    )
  })

  it('decrypts only through getApiKey, and survives a restart', async () => {
    ;(await load()).setKey('anthropic', `  ${ANTHROPIC_KEY}\n`) // trimmed on save
    vi.resetModules() // simulate an app restart: fresh module, same file
    const { getApiKey, getKeyStatus } = await load()

    expect(getKeyStatus('anthropic')).toMatchObject({ hasKey: true, masked: 'sk-...abcd' })
    expect(getApiKey('anthropic')).toBe(ANTHROPIC_KEY)
    expect(getApiKey('openai')).toBeNull()
  })

  it('keeps providers independent and deletes one without touching the other', async () => {
    const { setKey, deleteKey, getKeyStatus, getApiKey } = await load()
    setKey('openai', OPENAI_KEY)
    setKey('anthropic', ANTHROPIC_KEY)

    expect(deleteKey('openai')).toMatchObject({ hasKey: false, masked: null })
    expect(getKeyStatus('openai').hasKey).toBe(false)
    expect(getApiKey('anthropic')).toBe(ANTHROPIC_KEY)
  })

  it('removes the file when the last key is deleted', async () => {
    const { setKey, deleteKey } = await load()
    setKey('deepgram', 'a'.repeat(40))
    deleteKey('deepgram')
    expect(existsSync(join(mocks.userData, 'keys.json'))).toBe(false)
  })

  it('refuses to save, and writes nothing, when encryption is unavailable', async () => {
    mocks.safeStorage.isEncryptionAvailable.mockReturnValue(false)
    const { setKey, KeyStorageError } = await load()

    expect(() => setKey('openai', OPENAI_KEY)).toThrow(KeyStorageError)
    expect(() => setKey('openai', OPENAI_KEY)).toThrow(/Secure storage isn't available/)
    expect(existsSync(join(mocks.userData, 'keys.json'))).toBe(false)
    expect(mocks.safeStorage.encryptString).not.toHaveBeenCalled()
  })

  it.each([
    ['too short', 'sk-1'],
    ['contains a space', 'sk-abc def-ghijklmnop'],
    ['contains a line break', 'sk-abcdefgh\nijklmnop'],
    ['non-ASCII', 'sk-abcdéfghijklmnop']
  ])('rejects a malformed key (%s)', async (_label, key) => {
    const { setKey, KeyStorageError } = await load()
    expect(() => setKey('openai', key)).toThrow(KeyStorageError)
    expect(mocks.safeStorage.encryptString).not.toHaveBeenCalled()
  })

  it('gives a clear error when stored ciphertext cannot be decrypted', async () => {
    const { setKey } = await load()
    setKey('openai', OPENAI_KEY)
    const saved = JSON.parse(fileText())
    saved.keys.openai.encrypted = Buffer.from('garbage from another user').toString('base64')
    writeFileSync(join(mocks.userData, 'keys.json'), JSON.stringify(saved))

    const { getApiKey, KeyStorageError } = await load()
    expect(() => getApiKey('openai')).toThrow(KeyStorageError)
    expect(() => getApiKey('openai')).toThrow(/could not be decrypted/)
  })

  it('never puts the key in errors or log lines', async () => {
    const { setKey, getApiKey } = await load()
    setKey('openai', OPENAI_KEY)
    getApiKey('openai')
    const logged = JSON.stringify([...Object.values(mocks.log).flatMap((fn) => fn.mock.calls)])
    expect(logged).not.toContain(OPENAI_KEY)
  })

  it('backs up a corrupt file and starts fresh', async () => {
    writeFileSync(join(mocks.userData, 'keys.json'), '{ not json')
    const { getKeyStatus, setKey } = await load()

    expect(getKeyStatus('openai').hasKey).toBe(false)
    expect(readdirSync(mocks.userData).some((f) => f.startsWith('keys.json.corrupt-'))).toBe(true)
    setKey('openai', OPENAI_KEY)
    expect(JSON.parse(fileText()).keys.openai).toBeDefined()
  })
})
