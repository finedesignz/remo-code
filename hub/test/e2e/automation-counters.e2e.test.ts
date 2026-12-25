// The counter list behind GET /api/automation/lifetime, on a real Postgres. It holds the list's `used`
// equal to what the lifetime gate refuses on, and keeps the listing and its names per user.
// Skips cleanly without REMO_E2E_DB_URL.
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'

const maybe = process.env.REMO_E2E_DB_URL ? describe : describe.skip

maybe('lifetime counter list', () => {
  let harness: typeof import('./orchestrator-harness.ts')
  let h: import('./orchestrator-harness.ts').Harness
  let other: import('./orchestrator-harness.ts').Harness
  let dal: typeof import('../../src/db/automation-counters-dal.ts')
  let controls: typeof import('../../src/dispatch/automation-controls.ts')
  let sessionKey: string
  let healKey: string
  const run = crypto.randomUUID()

  const reserve = (key: string, token: string) =>
    controls.reserveInject({ userId: h.userId, sessionId: h.sessionId, token, counterKey: key })

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    harness = await import('./orchestrator-harness.ts')
    dal = await import('../../src/db/automation-counters-dal.ts')
    controls = await import('../../src/dispatch/automation-controls.ts')
    h = await harness.setupHarness()
    other = await harness.setupHarness()
    sessionKey = `session:${h.sessionId}`
    healKey = `heal:${h.userId}:github://acme/${run}`
  }, 30_000)

  afterAll(async () => {
    if (!h) return
    await h.sql`DELETE FROM automation_inject_ledger WHERE user_id = ANY(${[h.userId, other.userId]}::text[])`
    await harness.teardownHarness(h)
    await harness.teardownHarness(other)
  })

  test('counts unreleased injects since the last reset, highest first, like the gate', async () => {
    for (const t of ['a', 'b', 'c']) expect((await reserve(sessionKey, `${run}-${t}`)).ok).toBe(true)
    await reserve(healKey, `${run}-h`)
    await controls.releaseInject({ counterKey: sessionKey, token: `${run}-c` })

    const list = await dal.listLifetimeCounters(h.userId)
    expect(list.total).toBe(2)
    expect(list.counters.map((c) => [c.counter_key, c.kind, c.used])).toEqual([
      [sessionKey, 'session', 2],
      [healKey, 'heal', 1],
    ])
    expect(list.counters[1]!.name).toBe(`github://acme/${run}`)
    const [s] = await h.sql<{ name: string }[]>`SELECT name FROM sessions WHERE id = ${h.sessionId}`
    expect(list.counters[0]!.name).toBe(s!.name)

    process.env.REMO_AUTOMATION_LIFETIME_INJECT_CAP = '2'
    try {
      const gate = await controls.lifetimeCounterCheck({ userId: h.userId, sessionId: h.sessionId, counterKey: sessionKey } as any)
      expect(gate).toEqual({ ok: false, reason: 'lifetime_inject_exhausted:2>=2' })
    } finally {
      delete process.env.REMO_AUTOMATION_LIFETIME_INJECT_CAP
    }
  })

  test('another user sees none of it', async () => {
    expect(await dal.listLifetimeCounters(other.userId)).toEqual({ counters: [], total: 0 })
  })

  test('a reset removes the key, and the next inject counts from one', async () => {
    expect(await controls.resetLifetimeCounter({ userId: h.userId, counterKey: sessionKey })).toEqual({ ok: true })
    expect((await dal.listLifetimeCounters(h.userId)).counters.map((c) => c.counter_key)).toEqual([healKey])
    await reserve(sessionKey, `${run}-d`)
    const row = (await dal.listLifetimeCounters(h.userId)).counters.find((c) => c.counter_key === sessionKey)
    expect(row?.used).toBe(1)
  })
})
