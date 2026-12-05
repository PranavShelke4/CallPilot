import { describe, expect, it } from 'vitest'
import { Gate } from '../src/gate.js'
import { MemoryStore } from '../src/store.js'

function setup() {
  const store = new MemoryStore()
  let clock = new Date('2026-12-01T10:00:00Z')
  store.now = () => clock
  let reads = 0
  const getAccount = store.getAccount.bind(store)
  store.getAccount = async (id, email) => {
    reads++
    return getAccount(id, email)
  }
  const gate = new Gate(store, () => clock, { freshMs: 15_000, maxStaleMs: 120_000 })
  return {
    store,
    gate,
    reads: () => reads,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms)
    },
    at: (iso: string) => {
      clock = new Date(iso)
    }
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('Gate', () => {
  it('serves a cached entry without touching the store', async () => {
    const t = setup()
    await t.gate.get('u1', 'a@b.c')
    expect(t.reads()).toBe(1)
    await t.gate.get('u1', 'a@b.c')
    await t.gate.check('u1', 'a@b.c', () => true)
    expect(t.reads()).toBe(1)
  })

  it('refreshes in the background once not fresh, and reloads when too old', async () => {
    const t = setup()
    await t.gate.get('u1', 'a@b.c')
    t.advance(20_000)
    const stale = await t.gate.get('u1', 'a@b.c') // served at once…
    expect(stale.loadedAt).toBe(new Date('2026-12-01T10:00:00Z').getTime())
    await flush()
    expect(t.reads()).toBe(2) // …while a refresh ran
    t.advance(130_000)
    const reloaded = await t.gate.get('u1', 'a@b.c')
    expect(reloaded.loadedAt).toBe(new Date('2026-12-01T10:02:30Z').getTime())
  })

  it('a cached refusal is never trusted: it reloads and checks again', async () => {
    const t = setup()
    await t.gate.get('u1', 'a@b.c')
    await t.store.updateAccount('u1', 'a@b.c', (a) => ({ ...a, credits: 3 }))
    const result = await t.gate.check('u1', 'a@b.c', (e) => e.account.credits > 0)
    expect(result).toMatchObject({ ok: true, cached: false })
    expect(t.reads()).toBe(3) // first load, updateAccount, reload
  })

  it('counts usage locally and starts again at midnight UTC', async () => {
    const t = setup()
    await t.store.addUsage('u1', 'llm_tokens', 1000)
    expect((await t.gate.get('u1', 'a@b.c')).tokensToday).toBe(1000)
    t.gate.addTokens('u1', 500)
    t.gate.addSearch('u1')
    const e = await t.gate.get('u1', 'a@b.c')
    expect([e.tokensToday, e.searchesToday]).toEqual([1500, 1])
    t.at('2026-12-02T00:00:05Z')
    expect((await t.gate.get('u1', 'a@b.c')).tokensToday).toBe(0)
  })

  it('concurrent loads for one user share a single store read', async () => {
    const t = setup()
    await Promise.all([t.gate.get('u1', 'a@b.c'), t.gate.get('u1', 'a@b.c')])
    expect(t.reads()).toBe(1)
  })
})
