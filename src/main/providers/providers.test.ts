import { describe, expect, it, vi } from 'vitest'
import { LLM_CONFIG, LLM_PROVIDERS, STT_MODELS } from '@shared/llmModels'
import { healthStatus } from '@shared/providers'
import { STT_PROVIDERS } from '@shared/stt'

vi.mock('../logger', () => ({ createLogger: () => ({ info: vi.fn() }) }))

const { PROVIDER_REGISTRY, providerEntry, providersFor } = await import('./registry')
const { HealthMonitor } = await import('./health')

describe('provider registry', () => {
  it('lists every speech-to-text, answer and search provider', () => {
    expect(
      providersFor('stt')
        .map((p) => p.id)
        .sort()
    ).toEqual(['assemblyai', 'deepgram', 'openai', 'speechmatics'].sort())
    expect(
      providersFor('llm')
        .map((p) => p.id)
        .sort()
    ).toEqual(['anthropic', 'cerebras', 'gemini', 'groq', 'openai'].sort())
    expect(
      providersFor('search')
        .map((p) => p.id)
        .sort()
    ).toEqual(['gemini', 'openai', 'perplexity'].sort())
  })

  it('takes every model from the one config file', () => {
    for (const id of LLM_PROVIDERS) {
      const entry = providerEntry(id)!
      const llmModels = entry.models.filter((m) => m.kind === 'llm').map((m) => m.id)
      expect(llmModels).toEqual(LLM_CONFIG[id].models.map((m) => m.id))
    }
    for (const id of STT_PROVIDERS) {
      // Flux is a second Deepgram model, under the Deepgram entry.
      const entry = providerEntry(id === 'deepgram-flux' ? 'deepgram' : id)!
      const sttModels = entry.models.filter((m) => m.kind === 'stt').map((m) => m.id)
      expect(sttModels).toContain(STT_MODELS[id].id)
    }
  })

  it('derives capabilities', () => {
    const openai = providerEntry('openai')!
    expect(openai.capabilities).toMatchObject({ streaming: true, vision: true, webSearch: true })
    expect(providerEntry('groq')!.capabilities).toMatchObject({ vision: false, webSearch: false })
    expect(providerEntry('perplexity')!.capabilities).toMatchObject({
      streaming: false,
      webSearch: true
    })
    expect(providerEntry('deepgram')!.capabilities.languages).toContain('en')
    expect(providerEntry('anthropic')!.capabilities.languages).toBe('all')
  })

  it('defaults and fast models exist in each provider list', () => {
    for (const id of LLM_PROVIDERS) {
      const ids = LLM_CONFIG[id].models.map((m) => m.id)
      expect(ids).toContain(LLM_CONFIG[id].defaultModel)
      expect(ids).toContain(LLM_CONFIG[id].fastModel)
    }
    expect(PROVIDER_REGISTRY.length).toBe(9)
  })
})

describe('healthStatus', () => {
  it('is red when failing, amber when slow or rate limited, else green', () => {
    expect(healthStatus(false, 100, 'Invalid API key.')).toBe('red')
    expect(healthStatus(true, 2000, 'Key works.')).toBe('amber')
    expect(healthStatus(true, 100, 'Key works (rate limited right now).')).toBe('amber')
    expect(healthStatus(true, 300, 'Key works.')).toBe('green')
  })
})

describe('HealthMonitor', () => {
  type Ping = (id: string) => Promise<{ ok: boolean; message: string }>
  function setup(
    keys: string[],
    ping = vi.fn<Ping>(async () => ({ ok: true, message: 'Key works.' }))
  ) {
    let t = 0
    let tick: (() => void) | null = null
    const onChange = vi.fn()
    const monitor = new HealthMonitor({
      hasKey: (id) => keys.includes(id),
      ping: async (id) => {
        t += id === 'groq' ? 2500 : 200
        return ping(id)
      },
      onChange,
      now: () => t,
      setInterval: (fn, ms) => {
        expect(ms).toBe(60_000)
        tick = fn
        return 1
      },
      clearInterval: () => {
        tick = null
      }
    })
    return { monitor, ping, onChange, tick: () => tick?.() }
  }

  it('pings only configured providers, on start and every 60 s, until stopped', async () => {
    const { monitor, ping, onChange, tick } = setup(['openai', 'deepgram'])
    monitor.start()
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    expect(ping.mock.calls.map((c) => c[0]).sort()).toEqual(['deepgram', 'openai'])
    expect(monitor.healthOf('openai').status).toBe('green')
    expect(monitor.healthOf('anthropic').status).toBe('unknown')
    tick()
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(2))
    monitor.stop()
    expect(monitor.monitoring).toBe(false)
  })

  it('rates slow providers amber and failures red', async () => {
    const ping = vi.fn<Ping>(async (id) =>
      id === 'perplexity'
        ? { ok: false, message: 'Invalid API key.' }
        : { ok: true, message: 'Key works.' }
    )
    const { monitor } = setup(['groq', 'perplexity'], ping)
    await monitor.checkAll()
    expect(monitor.healthOf('groq')).toMatchObject({ status: 'amber' })
    expect(monitor.healthOf('perplexity')).toMatchObject({
      status: 'red',
      message: 'Invalid API key.'
    })
  })

  it('treats a throwing ping as red', async () => {
    const { monitor } = setup(
      ['anthropic'],
      vi.fn<Ping>(async () => {
        throw new Error('boom')
      })
    )
    await monitor.checkAll()
    expect(monitor.healthOf('anthropic')).toMatchObject({ status: 'red', message: 'boom' })
  })
})
