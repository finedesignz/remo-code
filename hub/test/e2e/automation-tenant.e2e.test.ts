// A second account on the real automation routes and a real Postgres: it can neither reset another
// account's run-limit count nor touch or read its stop switch.
// Skips cleanly without REMO_E2E_DB_URL.
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import { Hono } from 'hono'

const maybe = process.env.REMO_E2E_DB_URL ? describe : describe.skip

maybe('automation routes across accounts', () => {
  let harness: typeof import('./orchestrator-harness.ts')
  let a: import('./orchestrator-harness.ts').Harness
  let b: import('./orchestrator-harness.ts').Harness
  let controls: typeof import('../../src/dispatch/automation-controls.ts')
  let api: typeof import('../../src/api/automation.ts')

  async function call(who: { userId: string }, path: string, body?: object) {
    const app = new Hono<{ Variables: { userId: string; userRole: string } }>()
    app.use('*', async (c, next) => {
      c.set('userId', who.userId)
      c.set('userRole', 'user')
      await next()
    })
    app.route('/', api.automationApi as any)
    const res = await app.request(
      path,
      body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined,
    )
    return { status: res.status, json: (await res.json()) as any }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    harness = await import('./orchestrator-harness.ts')
    controls = await import('../../src/dispatch/automation-controls.ts')
    api = await import('../../src/api/automation.ts')
    a = await harness.setupHarness()
    b = await harness.setupHarness()
  }, 30_000)

  afterAll(async () => {
    if (!a) return
    const ids = [a.userId, b.userId]
    await a.sql`DELETE FROM automation_inject_ledger WHERE user_id = ANY(${ids}::text[])`
    await a.sql`DELETE FROM automation_kill_switch WHERE user_id::text = ANY(${ids}::text[])`
    await harness.teardownHarness(a)
    await harness.teardownHarness(b)
  })

  test("another account cannot see or reset this account's run-limit count", async () => {
    const key = `session:${a.sessionId}`
    await controls.reserveInject({ userId: a.userId, sessionId: a.sessionId, token: crypto.randomUUID(), counterKey: key })

    expect((await call(b, '/lifetime')).json).toMatchObject({ counters: [], total: 0 })
    expect((await call(b, '/lifetime/reset', { counter_key: key })).status).toBe(404)
    expect((await call(a, '/lifetime')).json.counters.map((c: any) => [c.counter_key, c.used])).toEqual([[key, 1]])
  })

  test("another account cannot engage, release or read this account's stop switch", async () => {
    const stop = { scope: 'session', session_id: a.sessionId }
    expect((await call(a, '/kill-switch/engage', stop)).status).toBe(200)
    const before = (await call(a, '/kill-switch')).json

    expect((await call(b, '/kill-switch/engage', stop)).status).toBe(404)
    expect((await call(b, '/kill-switch/release', stop)).status).toBe(404)
    // Their own account-wide release is theirs alone.
    expect((await call(b, '/kill-switch/release', { scope: 'user' })).json.released).toBe(false)

    expect((await call(a, '/kill-switch')).json).toEqual(before)
    const theirs = JSON.stringify((await call(b, '/kill-switch')).json)
    expect(theirs).not.toContain(a.sessionId)
    expect(theirs).not.toContain(a.userId)
  })
})
