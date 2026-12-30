// GOV-05 on real Postgres: nothing is capped until a cap is set; a set cap refuses new machine work with
// its own reason; a cap can only lower the hub's limit. Skips only when REMO_E2E_DB_URL is unset.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

maybeDescribe('account caps e2e', () => {
  let h: Harness
  let app: Hono<any>
  let controls: typeof import('../../src/dispatch/automation-controls.ts')

  const put = async (body: unknown) => {
    const res = await app.request('/api/automation/caps', { method: 'PUT', body: JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as any }
  }
  const gate = () => controls.automationKillSwitchGate.check({ userId: h.userId, sessionId: 's1' } as any)
  const counter = (key: string) => controls.lifetimeCounterCheck({ userId: h.userId, sessionId: 's1', counterKey: key } as any)

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    h = await setupHarness()
    controls = await import('../../src/dispatch/automation-controls.ts')
    const { automationApi } = await import('../../src/api/automation.ts')
    app = new Hono()
    app.use('*', async (c, next) => { c.set('userId', h.userId); await next() })
    app.route('/api/automation', automationApi)
    await h.sql`INSERT INTO token_usage (user_id, input_tokens) VALUES (${h.userId}, 600)`
  }, 60_000)

  afterAll(async () => { if (h) await teardownHarness(h) })

  test('unset caps change nothing', async () => {
    const res = await app.request('/api/automation/caps')
    const body = (await res.json()) as any
    expect([body.daily_tokens, body.lifetime_injects, body.today_tokens]).toEqual([null, null, 600])
    expect((await gate()).ok).toBe(true)
  })

  test('a daily token cap refuses new automated work and clearing it restores it', async () => {
    expect((await put({ daily_tokens: 500, lifetime_injects: null })).status).toBe(200)
    expect(await gate()).toEqual({ ok: false, reason: 'over_account_token_cap:600>=500' })
    await put({ daily_tokens: 601, lifetime_injects: null })
    expect((await gate()).ok).toBe(true)
  })

  test('a run skipped by an account cap or a spent turn counter does not count toward max_runs', async () => {
    const { countFiresForTask } = await import('../../src/db/scheduled-tasks-dal.ts')
    const [task] = await h.sql`
      INSERT INTO scheduled_tasks (user_id, name, task_type, target_kind, cron_expression, prompt)
      VALUES (${h.userId}, 'capped', 'dev', 'all_agents', '0 9 * * *', 'p') RETURNING id`
    for (const error of ['over_account_token_cap:600>=500', 'account_cap_error', 'lifetime_inject_exhausted:1>=1', 'over_daily_cost_cap', null])
      await h.sql`INSERT INTO scheduled_task_runs (task_id, user_id, status, scheduled_for, error, target_kind)
                  VALUES (${task.id}, ${h.userId}, 'skipped', now(), ${error}, 'all_agents')`
    expect(await countFiresForTask(task.id)).toBe(2)
  })

  test('a lifetime cap lowers the counter cap for the gate and the reservation', async () => {
    await put({ daily_tokens: null, lifetime_injects: 1 })
    const args = { userId: h.userId, sessionId: 's1', counterKey: `task:${h.userId}`, actor: 't' }
    expect((await controls.reserveInject({ ...args, token: 'a' })).ok).toBe(true)
    expect(await controls.reserveInject({ ...args, token: 'b' })).toEqual({ ok: false, reason: 'lifetime_inject_exhausted:1>=1' })
    expect((await counter(args.counterKey)).ok).toBe(false)
    await put({ daily_tokens: null, lifetime_injects: null })
    expect((await counter(args.counterKey)).ok).toBe(true)
  })

  test('raising or removing a cap counts as widening; setting or lowering one does not', async () => {
    const { widensCaps } = await import('../../src/api/automation.ts')
    const asks = (body: unknown) => widensCaps({ req: { json: async () => body }, get: () => h.userId })
    await put({ daily_tokens: null, lifetime_injects: null })
    expect(await asks({ daily_tokens: 500, lifetime_injects: 5 })).toBe(false)
    await put({ daily_tokens: 500, lifetime_injects: 5 })
    expect(await asks({ daily_tokens: 400, lifetime_injects: 5 })).toBe(false)
    expect(await asks({ daily_tokens: 501, lifetime_injects: 5 })).toBe(true)
    expect(await asks({ daily_tokens: 500, lifetime_injects: null })).toBe(true)
    await put({ daily_tokens: null, lifetime_injects: null })
  })

  test('a stored cap never beats a hub limit lowered later', async () => {
    await put({ daily_tokens: null, lifetime_injects: 50 })
    process.env.REMO_AUTOMATION_LIFETIME_INJECT_CAP = '2'
    try {
      expect(await controls.effectiveLifetimeCap(h.userId)).toBe(2)
    } finally {
      delete process.env.REMO_AUTOMATION_LIFETIME_INJECT_CAP
      await put({ daily_tokens: null, lifetime_injects: null })
    }
  })

  test('a cap can never be above the hub limit', async () => {
    expect((await put({ daily_tokens: 999_000_000_000, lifetime_injects: null })).body.error).toBe('above_hub_cap')
    expect((await put({ daily_tokens: null, lifetime_injects: 1_000_000 })).body.error).toBe('above_hub_cap')
    for (const bad of [{ daily_tokens: 0, lifetime_injects: null }, { daily_tokens: 5 }, {}]) expect((await put(bad)).status).toBe(400)
  })
})
