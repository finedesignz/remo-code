// hub/test/e2e/cap-qc.test.ts
// PTYCAP-09 - REAL-POSTGRES proof of the cap-hit -> QC trigger (09-SPEC, D-13).
// ONE gated test: drives the REAL dispatch() through the orchestrator inject seam against
// REMO_E2E_DB_URL. The DB-level checks (concurrent claim, restart survival, ceiling, throttle,
// DDL convergence) live in cap-qc-checks.ts and run from the gated schema-double-apply body.
// Skips cleanly without REMO_E2E_DB_URL (local dev host has no Postgres; Woodpecker's qc
// pipeline runs it against postgres:16).
import { describe, test, afterAll, beforeAll } from 'bun:test'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip

maybe('PTYCAP-09 e2e - cap-hit triggers exactly one bounded QC run on the real dispatch path', () => {
  let harness: typeof import('./orchestrator-harness.ts')
  let h: import('./orchestrator-harness.ts').Harness

  beforeAll(async () => {
    // the hub's shared sql (dispatch gates, cap-qc DAL, task-qc engine) must hit the SAME database
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    harness = await import('./orchestrator-harness.ts')
    h = await harness.setupHarness()
  }, 30_000)

  afterAll(async () => {
    if (h) await harness.teardownHarness(h)
  })

  test('session_inject_rate hit -> one event, one QC run, fix applied; repeat and task_qc origin add nothing', async () => {
    const { runCapQcDispatchChecks } = await import('./cap-qc-checks.ts')
    await runCapQcDispatchChecks({ sql: h.sql })
  }, 90_000)
})
