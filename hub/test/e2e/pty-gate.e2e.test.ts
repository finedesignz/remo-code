// hub/test/e2e/pty-gate.e2e.test.ts
// PTYCAP-06 - REAL-POSTGRES proof of the PTY pre-flight door end to end.
//
// Gap this closes: the PTY gate (checkPtyTurnPreflight), the governed-automation
// guard (flag + governors) and the kill switch each had DB-free unit tests and
// SQL-level real-Postgres proofs (automation-controls-checks.ts), but nothing drove
// the REAL door against REAL Postgres. This does: real gates -> real
// token_usage / automation_kill_switch / automation_inject_ledger rows.
//
// Skips cleanly without REMO_E2E_DB_URL (Woodpecker qc runs it on postgres:16).
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip

maybe('PTYCAP-06 e2e - PTY pre-flight door on real Postgres', () => {
  let harness: typeof import('./orchestrator-harness.ts')
  let preflight: typeof import('../../src/dispatch/pty-preflight.ts')
  let controls: typeof import('../../src/dispatch/automation-controls.ts')
  let h: import('./orchestrator-harness.ts').Harness

  const ENV = ['REMO_GOVERNED_AUTOMATION_PTY', 'REMO_ORCHESTRATOR_MAX_INJECTS_PER_HOUR', 'REMO_ORCHESTRATOR_DAILY_TOKEN_CAP', 'REMO_AUTOMATION_KILL_SWITCH']
  const saved: Record<string, string | undefined> = {}
  const ENGAGED_BY = `ptycap06-e2e-${Date.now()}`
  const COUNTER_KEY = `task:ptycap06-e2e-${Date.now()}`
  let tokenSeq = 0
  const nextToken = () => `ptycap06-turn-${Date.now()}-${++tokenSeq}`

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    for (const k of ENV) saved[k] = process.env[k]
    delete process.env.REMO_ORCHESTRATOR_DAILY_TOKEN_CAP // shipped default
    delete process.env.REMO_AUTOMATION_KILL_SWITCH
    process.env.REMO_ORCHESTRATOR_MAX_INJECTS_PER_HOUR = '100' // configured and far above this fixture (0 = governor_unconfigured refusal)
    harness = await import('./orchestrator-harness.ts')
    preflight = await import('../../src/dispatch/pty-preflight.ts')
    controls = await import('../../src/dispatch/automation-controls.ts')
    h = await harness.setupHarness()
    await h.sql`UPDATE users SET daily_cost_cap_usd = 100000.0000 WHERE id = ${h.userId}`
  }, 30_000)

  afterAll(async () => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    if (h) {
      await h.sql`DELETE FROM automation_kill_switch WHERE engaged_by = ${ENGAGED_BY}`
      await h.sql`DELETE FROM automation_inject_ledger WHERE counter_key = ${COUNTER_KEY}`
      await h.sql`DELETE FROM token_usage WHERE user_id = ${h.userId}`
      await harness.teardownHarness(h)
    }
  })

  async function ledgerRows(): Promise<number> {
    const rows = await h.sql<{ n: string }[]>`
      SELECT COUNT(*)::text AS n FROM automation_inject_ledger
       WHERE counter_key = ${COUNTER_KEY} AND kind = 'inject' AND released_at IS NULL`
    return Number(rows[0]?.n ?? 0)
  }

  test('human turn: admitted under the token cap, refused over it (cache-read alone), kill switch never gates a human', async () => {
    await h.sql`DELETE FROM token_usage WHERE user_id = ${h.userId}`
    expect(await preflight.checkPtyTurnPreflight({ userId: h.userId, sessionId: h.sessionId, actor: 'human' })).toEqual({ ok: true })

    await h.sql`
      INSERT INTO token_usage (user_id, session_id, model, input_tokens, output_tokens,
        cache_creation_input_tokens, cache_read_input_tokens, cost_usd, cost_source, created_at)
      VALUES (${h.userId}, ${h.sessionId}, 'claude-test', 0, 0, 0, 1400000000, 0, 'sdk', now())`
    const over = await preflight.checkPtyTurnPreflight({ userId: h.userId, sessionId: h.sessionId, actor: 'human' })
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.reason.startsWith('over_daily_token_cap:')).toBe(true)

    await h.sql`DELETE FROM token_usage WHERE user_id = ${h.userId}`
    await controls.engageKillSwitch({ scope: 'user', userId: h.userId, reason: 'ptycap06 e2e', engagedBy: ENGAGED_BY })
    try {
      expect(await preflight.checkPtyTurnPreflight({ userId: h.userId, sessionId: h.sessionId, actor: 'human' })).toEqual({ ok: true })
    } finally {
      await controls.releaseKillSwitch({ scope: 'user', userId: h.userId, releasedBy: ENGAGED_BY })
    }
  }, 30_000)

  // MSESS CAP-05: the ceiling belongs to the USER, so a repo's second session buys no extra budget.
  test('two sessions of one repo share one ceiling: spend split between them refuses BOTH, including one that spent nothing', async () => {
    const { recordTokenUsage, usageBySession } = await import('../../src/db/token-usage-dal.ts')
    const handles = [crypto.randomUUID(), crypto.randomUUID()]
    // Separate worktree folders, as an extra session gets by default.
    const [second, idle] = await Promise.all(handles.map(async (handle, i) => {
      const [row] = await h.sql<{ id: string }[]>`
        INSERT INTO sessions (user_id, name, project_dir, token_hash, session_handle, concurrent_writes_acknowledged)
        VALUES (${h.userId}, ${`msess06-${i}`}, ${`/tmp/msess06-${handle}`}, ${handle}, ${handle}, false) RETURNING id`
      return row.id
    }))
    const spend = (sessionId: string, tokens: number) => recordTokenUsage({
      userId: h.userId, sessionId, model: 'claude-test', runnerType: 'pty-interactive', costUsd: 0, costSource: 'estimated',
      inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: tokens,
    })
    const submit = (sessionId: string) => preflight.checkPtyTurnPreflight({ userId: h.userId, sessionId, actor: 'human' })
    process.env.REMO_ORCHESTRATOR_DAILY_TOKEN_CAP = '1000'
    try {
      await h.sql`DELETE FROM token_usage WHERE user_id = ${h.userId}`
      await spend(h.sessionId, 600)
      expect(await submit(second)).toEqual({ ok: true })
      await spend(second, 600) // neither session is over 1000 on its own
      for (const id of [h.sessionId, second, idle]) {
        expect(await submit(id)).toEqual({ ok: false, reason: 'over_daily_token_cap:1200>=1000' })
      }
      const bySession = new Map((await usageBySession(h.userId)).map((r) => [r.session_id, r.cache_read_input_tokens]))
      expect([bySession.get(h.sessionId), bySession.get(second), bySession.get(idle)]).toEqual([600, 600, undefined])
    } finally {
      delete process.env.REMO_ORCHESTRATOR_DAILY_TOKEN_CAP
      await h.sql`DELETE FROM token_usage WHERE user_id = ${h.userId}`
      await h.sql`DELETE FROM sessions WHERE id IN ${h.sql([second, idle])}`
    }
  }, 30_000)

  test('automation, flag OFF: refused automation_blocked_on_pty, no ledger row', async () => {
    delete process.env.REMO_GOVERNED_AUTOMATION_PTY
    const r = await preflight.checkPtyTurnPreflight({
      userId: h.userId, sessionId: h.sessionId, actor: 'automation', counterKey: COUNTER_KEY, turnToken: nextToken(),
    })
    expect(r).toEqual({ ok: false, reason: 'automation_blocked_on_pty:automation' })
    expect(await ledgerRows()).toBe(0)
  }, 30_000)

  test('automation, flag ON, kill switch engaged: refused with the halt reason before any spend gate; release re-admits and counts exactly one inject', async () => {
    process.env.REMO_GOVERNED_AUTOMATION_PTY = '1'
    await controls.engageKillSwitch({ scope: 'user', userId: h.userId, reason: 'ptycap06 e2e', engagedBy: ENGAGED_BY })
    let released = false
    try {
      const halted = await preflight.checkPtyTurnPreflight({
        userId: h.userId, sessionId: h.sessionId, actor: 'automation', counterKey: COUNTER_KEY, turnToken: nextToken(),
      })
      expect(halted.ok).toBe(false)
      if (!halted.ok) expect(halted.reason.startsWith('automation_blocked_on_pty:automation:')).toBe(true)
      expect(await ledgerRows()).toBe(0)
      released = (await controls.releaseKillSwitch({ scope: 'user', userId: h.userId, releasedBy: ENGAGED_BY })).released
      expect(released).toBe(true)
    } finally {
      if (!released) await controls.releaseKillSwitch({ scope: 'user', userId: h.userId, releasedBy: ENGAGED_BY })
    }

    const token = nextToken()
    const input = { userId: h.userId, sessionId: h.sessionId, actor: 'automation' as const, counterKey: COUNTER_KEY, turnToken: token }
    expect(await preflight.checkPtyTurnPreflight(input)).toEqual({ ok: true })
    expect(await ledgerRows()).toBe(1)
    // same turn token again is idempotent: still one inject
    expect(await preflight.checkPtyTurnPreflight(input)).toEqual({ ok: true })
    expect(await ledgerRows()).toBe(1)
  }, 30_000)

  test('automation, flag ON: a missing counter key is refused (fail closed), nothing counted', async () => {
    process.env.REMO_GOVERNED_AUTOMATION_PTY = '1'
    const before = await ledgerRows()
    const noKey = await preflight.checkPtyTurnPreflight({
      userId: h.userId, sessionId: h.sessionId, actor: 'automation', turnToken: nextToken(),
    })
    expect(noKey.ok).toBe(false)
    if (!noKey.ok) expect(noKey.reason).toContain('lifetime_counter_key_missing')
    expect(await ledgerRows()).toBe(before)
  }, 30_000)
})
