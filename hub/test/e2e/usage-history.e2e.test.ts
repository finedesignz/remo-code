// GOV-03: the per-day spend ledger on real Postgres, bucketed in the account's time zone and never
// another account's. Skips only when REMO_E2E_DB_URL is unset.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

maybeDescribe('usage history e2e', () => {
  let h: Harness
  let other: Harness
  let app: Hono<any>

  const get = async (qs = '') => {
    const res = await app.request(`/api/usage/history${qs}`)
    return { status: res.status, body: (await res.json()) as any }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    h = await setupHarness()
    other = await setupHarness()
    await h.sql`UPDATE users SET timezone = 'America/Los_Angeles' WHERE id = ${h.userId}`
    // 04:00 UTC is the previous evening in Los Angeles. Two rows on one local day are summed.
    const add = (x: Harness, at: string, tokens: number) => x.sql`
      INSERT INTO token_usage (user_id, input_tokens, cache_read_input_tokens, cost_usd, created_at)
      VALUES (${x.userId}, ${tokens}, ${tokens}, 0.5,
              (date_trunc('day', now() AT TIME ZONE 'UTC') + ${at}::interval) AT TIME ZONE 'UTC')`
    await add(h, '-2 days 04 hours', 10)
    await add(h, '-3 days 12 hours', 5)
    await add(h, '-200 days 12 hours', 7)
    await add(other, '-2 days 04 hours', 1000)
    const { usage } = await import('../../src/api/usage.ts')
    app = new Hono()
    app.use('*', async (c, next) => { c.set('userId', h.userId); await next() })
    app.route('/api/usage', usage)
  }, 60_000)

  afterAll(async () => {
    if (h) {
      await teardownHarness(other)
      await teardownHarness(h)
    }
  })

  test('one row per local day, newest first, this account only, within the window', async () => {
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.timezone).toBe('America/Los_Angeles')
    expect(body.days.map((d: any) => [d.tokens, d.cost_usd])).toEqual([[30, 1]])
    expect((await get('?days=365')).body.days.map((d: any) => d.tokens)).toEqual([30, 14])
    for (const qs of ['?days=0', '?days=367', '?days=x']) expect((await get(qs)).status).toBe(400)
  })
})
