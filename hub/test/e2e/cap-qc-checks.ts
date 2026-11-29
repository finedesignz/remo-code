// hub/test/e2e/cap-qc-checks.ts
// PTYCAP-09 - REAL-POSTGRES proof of the cap-hit -> QC trigger (09-SPEC, D-13).
//
// NOT a test file (no test() call). Like task-qc-checks.ts it is a plain helper called from the
// BODY of REMO_E2E_DB_URL-gated e2e tests, so it runs in Woodpecker's qc pipeline (postgres:16).
// There is no local Postgres on the dev host: locally the enclosing describe is skipped and none
// of this executes.
//
//   runCapQcDbChecks       - DDL convergence on re-apply (tables/PK/indexes/rows), 50-way concurrent
//                            claim => exactly 1 (advisory lock + PK), restart survival (second pool),
//                            daily ceiling (3 distinct causes then refusal), escalation throttle
//                            (one winner per window under 50 concurrent calls).
//   runCapQcDispatchChecks - the REAL dispatch() path: session_inject_rate cap with spend caps UNDER
//                            => one cap_hit_events row => ONE QC run => payload backfilled => a
//                            repeat adds no run/claim => an origin:'task_qc' hit adds none.
//
// Cleans up ONLY rows carrying its unique scratch prefix (users cascade) in finally and restores
// every env var it touches.
import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'

type Sql = any

const mkUser = async (sql: Sql, prefix: string, tag: string): Promise<string> => {
  const rows = await sql<{ id: string }[]>`
    INSERT INTO users (email, password_hash, role)
    VALUES (${`${prefix}-${tag}@invalid.local`}, 'x', 'user') RETURNING id`
  return rows[0].id
}

const cleanup = async (sql: Sql, prefix: string): Promise<void> => {
  await sql`DELETE FROM users WHERE email LIKE ${prefix + '-%'}`
}

const saveEnv = (keys: string[]): (() => void) => {
  const saved: Record<string, string | undefined> = {}
  for (const k of keys) saved[k] = process.env[k]
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

const CAP_TABLES = ['cap_hit_events', 'cap_qc_claims', 'cap_qc_escalations']

/** Structural fingerprint of the three cap tables: columns, constraints, indexes (names + definitions). */
async function structure(sql: Sql): Promise<string> {
  const cols = await sql<any[]>`
    SELECT table_name, column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = ANY(${CAP_TABLES})
     ORDER BY table_name, ordinal_position`
  const cons = await sql<any[]>`
    SELECT c.conrelid::regclass::text AS tbl, c.conname, pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
     WHERE c.conrelid::regclass::text = ANY(${CAP_TABLES})
     ORDER BY 1, 2`
  const idx = await sql<any[]>`
    SELECT tablename, indexname, indexdef FROM pg_indexes
     WHERE schemaname = current_schema() AND tablename = ANY(${CAP_TABLES})
     ORDER BY 1, 2`
  return JSON.stringify({ cols, cons, idx })
}

export interface CapQcDbChecksArgs {
  /** Client bound to a database whose schema.sql has been applied. */
  sql: Sql
  /** Re-applies the whole schema.sql strictly (the host test's applySchemaStrict). */
  applySchema: () => Promise<void>
  /** Opens a NEW pool against the same database/namespace ("process restart"). Caller closes nothing; we end it. */
  reopen: () => Sql
}

export async function runCapQcDbChecks(a: CapQcDbChecksArgs): Promise<void> {
  const { sql } = a
  const P = `e2e-cqdb-${randomUUID().slice(0, 8)}`
  const restoreEnv = saveEnv(['REMO_CAP_QC_DAILY_RUNS', 'REMO_CAP_QC_DEDUPE_WINDOW_MS', 'REMO_CAP_QC_ESCALATION_THROTTLE_MS'])
  const budget = await import('../../src/cap-qc/budget.ts')
  const dal = await import('../../src/cap-qc/dal.ts')
  const flags = await import('../../src/cap-qc/flags.ts')

  try {
    // ---- (c) DDL convergence: re-apply twice, structure + rows unchanged ----------------------
    const U0 = await mkUser(sql, P, 'ddl')
    const bucket0 = flags.windowBucket(Date.now(), flags.dedupeWindowMs())
    await sql`INSERT INTO cap_hit_events (user_id, cap, origin, window_bucket, disposition) VALUES (${U0}, 'daily_token', 'scheduler', ${bucket0}, 'qc_enqueued')`
    await sql`INSERT INTO cap_qc_claims (user_id, cap, task_key, window_bucket, event_id) VALUES (${U0}, 'daily_token', 't1', ${bucket0}, 'ev1')`
    await sql`INSERT INTO cap_qc_escalations (user_id, cap) VALUES (${U0}, 'daily_token')`
    const before = await structure(sql)
    await a.applySchema()
    await a.applySchema()
    expect(await structure(sql)).toBe(before)
    const pk = await sql<any[]>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'cap_qc_claims'::regclass AND contype = 'p'`
    expect(pk[0].def).toContain('user_id, cap, task_key, window_bucket')
    expect((await sql`SELECT count(*)::int AS n FROM cap_hit_events WHERE user_id = ${U0}`)[0].n).toBe(1)
    expect((await sql`SELECT count(*)::int AS n FROM cap_qc_claims WHERE user_id = ${U0}`)[0].n).toBe(1)
    expect((await sql`SELECT count(*)::int AS n FROM cap_qc_escalations WHERE user_id = ${U0}`)[0].n).toBe(1)

    // ---- (a) 50 concurrent claims for the SAME key => exactly one claimed ---------------------
    process.env.REMO_CAP_QC_DAILY_RUNS = '10'
    process.env.REMO_CAP_QC_DEDUPE_WINDOW_MS = '3600000'
    const UA = await mkUser(sql, P, 'conc')
    const claimArgs = { userId: UA, cap: 'daily_token' as const, taskKey: `${P}-task` }
    const results = await Promise.all(Array.from({ length: 50 }, () => budget.claimQcRun(claimArgs, sql)))
    expect(results.filter((r) => r.kind === 'claimed').length).toBe(1)
    expect(results.filter((r) => r.kind === 'deduped').length).toBe(49)
    expect((await sql`SELECT count(*)::int AS n FROM cap_qc_claims WHERE user_id = ${UA}`)[0].n).toBe(1)

    // ---- (b) restart survival: a brand-new pool sees the claim => deduped ---------------------
    const reopened = a.reopen()
    try {
      const again = await budget.claimQcRun(claimArgs, reopened)
      expect(again.kind).toBe('deduped')
      expect((await reopened`SELECT count(*)::int AS n FROM cap_qc_claims WHERE user_id = ${UA}`)[0].n).toBe(1)
    } finally {
      await reopened.end({ timeout: 5 })
    }

    // ---- (d) daily ceiling: 3 distinct causes claimed, the 4th refused ------------------------
    process.env.REMO_CAP_QC_DAILY_RUNS = '3'
    const UD = await mkUser(sql, P, 'ceil')
    const kinds: string[] = []
    for (const k of ['k1', 'k2', 'k3', 'k4']) {
      kinds.push((await budget.claimQcRun({ userId: UD, cap: 'daily_token', taskKey: `${P}-${k}` }, sql)).kind)
    }
    expect(kinds).toEqual(['claimed', 'claimed', 'claimed', 'no_budget'])
    expect((await sql`SELECT count(*)::int AS n FROM cap_qc_claims WHERE user_id = ${UD}`)[0].n).toBe(3)

    // ---- (e) throttle: exactly one winner per window under 50 concurrent calls ----------------
    const UE = await mkUser(sql, P, 'thr')
    const t = new Date()
    const cutoff = new Date(t.getTime() - 3_600_000)
    const wins = await Promise.all(Array.from({ length: 50 }, () => dal.tryEscalationSlot(sql, UE, 'daily_cost', t, cutoff)))
    expect(wins.filter(Boolean).length).toBe(1)
    // a later window (cutoff after last_sent_at) wins again, once
    const later = new Date(t.getTime() + 7_200_000)
    const wins2 = await Promise.all(
      Array.from({ length: 50 }, () => dal.tryEscalationSlot(sql, UE, 'daily_cost', later, new Date(later.getTime() - 3_600_000))),
    )
    expect(wins2.filter(Boolean).length).toBe(1)
  } finally {
    restoreEnv()
    await cleanup(sql, P)
  }
}

export interface CapQcDispatchChecksArgs {
  /** Harness client bound to REMO_E2E_DB_URL (the same database the hub's shared sql uses; DATABASE_URL already points at it). */
  sql: Sql
}

const DISPATCH_ENV = [
  'REMO_CAP_QC_ENABLED',
  'REMO_TASK_QC_ENABLED',
  'REMO_TASK_QC_AUTOFIX',
  'REMO_ORCHESTRATOR_MAX_INJECTS_PER_HOUR',
  'REMO_ORCHESTRATOR_DAILY_TOKEN_CAP',
  'REMO_CAP_QC_DAILY_RUNS',
  'REMO_CAP_QC_DEDUPE_WINDOW_MS',
  'REMO_CAP_QC_ESCALATION_THROTTLE_MS',
  'E4A_API_KEY',
  'E4A_INBOX_ID',
]

export async function runCapQcDispatchChecks(a: CapQcDispatchChecksArgs): Promise<void> {
  const { sql } = a
  const P = `e2e-cqd-${randomUUID().slice(0, 8)}`
  const restoreEnv = saveEnv(DISPATCH_ENV)
  const pipeline = await import('../../src/dispatch/pipeline.ts')
  const inject = await import('../../src/orchestrator/inject.ts')
  const emit = await import('../../src/cap-qc/emit.ts')
  const handle = await import('../../src/cap-qc/handle.ts')

  try {
    process.env.REMO_CAP_QC_ENABLED = '1'
    process.env.REMO_TASK_QC_ENABLED = '1'
    process.env.REMO_TASK_QC_AUTOFIX = '1'
    process.env.REMO_ORCHESTRATOR_MAX_INJECTS_PER_HOUR = '2'
    process.env.REMO_CAP_QC_DAILY_RUNS = '5'
    process.env.REMO_CAP_QC_DEDUPE_WINDOW_MS = '3600000'
    process.env.REMO_CAP_QC_ESCALATION_THROTTLE_MS = '3600000'
    delete process.env.REMO_ORCHESTRATOR_DAILY_TOKEN_CAP // shipped default: spend stays UNDER
    // never send a real email from a test: sendEmail returns false when E4A is unconfigured
    delete process.env.E4A_API_KEY
    delete process.env.E4A_INBOX_ID

    const U = await mkUser(sql, P, 'u')
    await sql`UPDATE users SET daily_cost_cap_usd = 100000.0000 WHERE id = ${U}`
    // both sessions share one repo_key (the Phase 8 sibling-backfill detector only matches same-repo siblings);
    // the sibling's is_rootless=true exempts it from the (user_id, repo_key) unique index
    const mkSession = async (tag: string): Promise<string> =>
      (
        await sql<{ id: string }[]>`
          INSERT INTO sessions (user_id, name, project_dir, token_hash, status, repo_key, is_rootless)
          VALUES (${U}, ${`${P}-${tag}`}, ${`/tmp/${P}-${tag}`}, ${'th-' + randomUUID()}, 'online', ${`${P}-repo`}, ${tag === 'sibling'}) RETURNING id`
      )[0].id
    const mkTask = async (name: string, sessionId: string, payload: Record<string, unknown>): Promise<string> =>
      (
        await sql<{ id: string }[]>`
          INSERT INTO scheduled_tasks (user_id, session_id, name, cron_expression, cron_expr, prompt, enabled, task_type,
                                       target_kind, target_id, payload, timezone, schedule_kind, next_fire_at)
          VALUES (${U}, ${sessionId}, ${name}, '0 9 * * *', '0 9 * * *', ${name}, true, 'log_check',
                  'session', ${sessionId}, ${payload}::jsonb, 'UTC', 'cron', now() + interval '1 hour')
          RETURNING id`
      )[0].id

    const SIB = `${P}-sibling-app-uuid`
    const sRun = await mkSession('runaway')
    const sSib = await mkSession('sibling')
    const T_RUN = await mkTask(`${P}-runaway`, sRun, {}) // missing application_uuid
    await mkTask(`${P}-sibling`, sSib, { application_uuid: SIB })
    // the enabled task_qc auditor row (session-less, as the Phase 8 seed creates it)
    const T_QC = (
      await sql<{ id: string }[]>`
        INSERT INTO scheduled_tasks (user_id, session_id, name, cron_expression, cron_expr, prompt, enabled, task_type,
                                     target_kind, target_id, payload, timezone, schedule_kind, next_fire_at)
        VALUES (${U}, NULL, ${`${P}-qc`}, '0 4 * * *', '0 4 * * *', 'Task quality audit', true, 'task_qc',
                'session', NULL, '{}'::jsonb, 'UTC', 'cron', now() + interval '1 hour') RETURNING id`
    )[0].id

    // the runaway session carries the spend (UNDER every spend cap) and a burst of recent injects
    await sql`
      INSERT INTO token_usage (user_id, session_id, model, input_tokens, output_tokens,
                               cache_creation_input_tokens, cache_read_input_tokens, cost_usd, cost_source, created_at)
      VALUES (${U}, ${sRun}, 'claude-test', 1000, 1000, 0, 0, 0, 'sdk', now())`
    await sql`
      INSERT INTO routine_run_log (session_id, command, outcome, created_at)
      SELECT ${sRun}, 'e2e-burst', 'dispatched', now() - make_interval(mins => g) FROM generate_series(1, 3) AS g`

    const sent: string[] = []
    const channel = { ws: { send: (f: string) => { sent.push(f) } }, userId: U, sessionId: sRun }
    const injectDeps: any = {
      dispatch: pipeline.dispatch, // REAL dispatch => REAL gate list => REAL observer
      getChannel: ((sid: string) => (sid === sRun ? channel : undefined)) as any,
      isSessionLive: (async (sid: string) => sid === sRun) as any,
    }
    const hit = async (tag: string) =>
      inject.injectOrchestratorPrompt(
        { userId: U, sessionId: sRun, token: `orch:${sRun}:${tag}:${Date.now()}`, prompt: `cap-qc e2e probe ${tag}` },
        injectDeps,
      )

    const qcRuns = async () =>
      Number((await sql`SELECT count(*)::int AS n FROM scheduled_task_runs WHERE task_id = ${T_QC}`)[0].n)
    const claims = async () => Number((await sql`SELECT count(*)::int AS n FROM cap_qc_claims WHERE user_id = ${U}`)[0].n)
    const events = async () => Number((await sql`SELECT count(*)::int AS n FROM cap_hit_events WHERE user_id = ${U}`)[0].n)
    // The emitter is fire-and-forget (no completion event exists), so wait on the observable
    // end state with a bounded deadline.
    const until = async (what: string, ok: () => Promise<boolean>, ms = 30_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) {
        if (await ok()) return
        await new Promise((r) => setTimeout(r, 250))
      }
      throw new Error(`cap-qc e2e: timed out waiting for ${what}`)
    }

    pipeline._reset()
    emit._resetStormGuard()

    // ---- cap hit: session_inject_rate, spend caps UNDER -> refused (skipped) ------------------
    const out = await hit('first')
    expect(out.kind).toBe('refused')
    if (out.kind === 'refused') expect(out.reason.startsWith('over_session_inject_rate:')).toBe(true)
    expect(sent.length).toBe(0)

    await until('QC run finished', async () => {
      const r = await sql<any[]>`SELECT status FROM scheduled_task_runs WHERE task_id = ${T_QC} ORDER BY started_at DESC LIMIT 1`
      return r.length > 0 && r[0].status !== 'pending' && r[0].status !== 'in_flight'
    })
    expect(await events()).toBe(1)
    expect(await claims()).toBe(1)
    expect(await qcRuns()).toBe(1)
    const ev = (await sql<any[]>`SELECT cap, origin, disposition, top_spender_task_id, qc_run_id FROM cap_hit_events WHERE user_id = ${U}`)[0]
    expect(ev.cap).toBe('session_inject_rate')
    expect(ev.origin).toBe('orchestrator')
    expect(ev.disposition).toBe('qc_enqueued')
    expect(ev.top_spender_task_id).toBe(T_RUN)
    expect(ev.qc_run_id).toBeTruthy()
    // CQ-05: the allowlisted fix was applied to the runaway task, nothing else was touched
    const fixed = (await sql<any[]>`SELECT payload FROM scheduled_tasks WHERE id = ${T_RUN}`)[0]
    expect(fixed.payload.application_uuid).toBe(SIB)

    // ---- an identical second cap-hit (storm guard cleared): the DB claim dedupes -------------
    emit._resetStormGuard()
    const out2 = await hit('second')
    expect(out2.kind).toBe('refused')
    await new Promise((r) => setTimeout(r, 1500)) // give a (wrongly) spawned run time to appear
    expect(await qcRuns()).toBe(1)
    expect(await claims()).toBe(1)

    // ---- a cap-hit that originates from the QC itself adds no run and no claim (AR-1) ---------
    const evBefore = await events()
    await handle.handleCapHit({
      user_id: U,
      cap: 'session_inject_rate',
      origin: 'task_qc',
      reason: 'over_session_inject_rate:3>=2',
      task_id: T_QC,
      session_id: null,
      top_spender_task_id: T_RUN,
      share_pct: null,
      candidates: [T_RUN],
      observed_at: new Date(),
    })
    expect(await qcRuns()).toBe(1)
    expect(await claims()).toBe(1)
    // it may only add an audit/escalation ledger row, never a claim
    expect(await events()).toBeGreaterThanOrEqual(evBefore)
  } finally {
    restoreEnv()
    await cleanup(sql, P)
  }
}
