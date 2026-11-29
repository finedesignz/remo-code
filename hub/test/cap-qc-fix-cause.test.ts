/**
 * PTYCAP-09 CQ-05 (Task 7): the cap-triggered pass is the Phase 8 engine, scoped to the attributed
 * candidates, fixing the cause only through the three allowlisted kinds. Real engine over the
 * strict task-qc recording fake; the cap-qc tables are served by the cap-qc fake.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createTaskQcFakeSql } from './fixtures/task-qc-fake-sql.ts'
import { createCapQcFakeSql } from './fixtures/cap-qc-fake-sql.ts'

const qcFake = createTaskQcFakeSql()
const capFake = createCapQcFakeSql()
const forbidden = { dispatch: 0, inject: 0 }
const escalations: Array<{ reason: string; ctx: any }> = []

mock.module('../src/db/postgres.ts', () => ({ sql: qcFake.sql }))
mock.module('../src/cap-qc/escalate.ts', () => ({
  escalate: async (_e: any, reason: string, ctx: any) => void escalations.push({ reason, ctx }),
}))
mock.module('../src/dispatch/pipeline.ts', () => ({ dispatch: async () => void forbidden.dispatch++ }))
mock.module('../src/orchestrator/inject.ts', () => ({ injectOrchestratorPrompt: async () => void forbidden.inject++ }))
afterAll(() => mock.restore())

const { runTaskQcPass } = await import('../src/task-qc/engine.ts')
const { runCapQc } = await import(`../src/cap-qc/run.ts?t=${Date.now()}`)

const USER = '00000000-0000-0000-0000-0000000000a1'
const NOW = new Date('2026-10-13T12:00:00.000Z')
const fresh = () => ({
  last_fire_at: new Date(NOW.getTime() - 3_600_000).toISOString(),
  next_fire_at: new Date(NOW.getTime() + 3_600_000).toISOString(),
})
const mk = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  user_id: USER,
  name: `Task ${id}`,
  task_type: 'dev',
  enabled: true,
  schedule_kind: 'cron',
  cron_expr: '0 3 * * *',
  cron_expression: '0 3 * * *',
  timezone: 'UTC',
  created_at: '2026-09-01T00:00:00.000Z',
  target_kind: 'session',
  target_id: 'live-1',
  session_id: 'live-1',
  prompt: `prompt-${id}`,
  payload: {},
  teab_repo_ident: null,
  ...fresh(),
  ...over,
})
const okRun = (taskId: string) => ({ id: `ok-${taskId}`, task_id: taskId, status: 'success', error: null, started_at: new Date(NOW.getTime() - 3_600_000).toISOString() })

let store: Record<string, any>
let runs: any[]
let siblings: any[]

beforeEach(() => {
  qcFake.reset()
  capFake.state.tasks.length = 0
  capFake.state.users.length = 0
  capFake.state.ledger.length = 0
  capFake.state.tasks.push({ id: 'qc-task', user_id: USER, task_type: 'task_qc' })
  capFake.state.users.push({ id: USER, email: 'owner@example.com', timezone: 'UTC' })
  escalations.length = 0
  forbidden.dispatch = 0
  forbidden.inject = 0
  store = {}
  runs = []
  siblings = []
  qcFake.onSelect(/FROM scheduled_tasks WHERE user_id/, () => Object.values(store))
  qcFake.onSelect(/ROW_NUMBER/, () => runs)
  qcFake.onSelect(/FROM sessions WHERE user_id = \? AND id = ANY/, () => [{ id: 'live-1', status: 'online', deleted_at: null, last_activity: null, created_at: null, repo_key: 'o/r' }])
  qcFake.onSelect(/FROM sessions WHERE user_id = \? AND repo_key/, () => [])
  qcFake.onSelect(/FROM users/, () => [{ timezone: 'UTC' }])
  qcFake.onSelect(/FROM scheduled_tasks t/, () => siblings)
  qcFake.onSelect(/FROM scheduled_tasks WHERE id = \? AND user_id = \? FOR UPDATE/, (v) => (store[v[0]] ? [store[v[0]]] : []))
  qcFake.onSelect(/FROM sessions WHERE id = \? FOR UPDATE/, (v) => [{ id: v[0] }])
  qcFake.onSelect(/FROM scheduled_task_runs WHERE task_id = \? AND status IN/, () => [])
  qcFake.onSelect(/FROM scheduled_task_runs WHERE session_id = \? AND status IN/, () => [])
  qcFake.on(/^UPDATE scheduled_tasks SET payload/, (v) => [{ payload: { application_uuid: v[0] } }])
  qcFake.onInsert(/INSERT INTO task_qc_findings/, () => [{ id: `f-${qcFake.state.writes().length}` }])
})

interface Harness {
  scopes: any[]
  digests: any[]
  finalized: any[]
}

async function drive(autofix: boolean, candidates: string[]): Promise<Harness> {
  const h: Harness = { scopes: [], digests: [], finalized: [] }
  await runCapQc(
    {
      event: { user_id: USER, cap: 'session_inject_rate', origin: 'scheduler', reason: 'over_session_inject_rate:9>=4', task_id: null, session_id: 'live-1', top_spender_task_id: candidates[0] ?? null, share_pct: 80, candidates, observed_at: NOW },
      candidates,
      eventId: 'ev-1',
    },
    {
      db: capFake.sql,
      isTaskQcEnabled: () => true,
      killSwitchHalted: async () => false,
      spendCapExceeded: async () => false,
      claimTaskQcRun: async () => ({ id: 'run-1' }),
      reserveTaskQcSlot: async () => ({ ok: true }),
      releaseTaskQcSlot: async () => {},
      haltBeforeMachineSend: async () => ({ ok: true }),
      runTaskQcPass: async (a: any) => {
        h.scopes.push(a.scope)
        return runTaskQcPass({
          ...a,
          deps: { ...a.deps, now: NOW, q: qcFake.sql, clock: () => NOW.getTime(), resolveAppUuid: async () => null, autofix },
        })
      },
      deliverDigest: async (report: any) => {
        h.digests.push(report)
        return { delivered: true, shown: report.findings }
      },
      finalizeRun: async (id: string, status: string, error: string | null) => void h.finalized.push({ id, status, error }),
    },
  )
  return h
}

const taskUpdates = () => qcFake.state.updatesTo('scheduled_tasks')
const seedRunaway = () => {
  store = { runaway: mk('runaway', { task_type: 'log_check' }) } // payload missing application_uuid
  runs = [okRun('runaway')]
}

describe('cause is fixed only through the allowlist', () => {
  test('one sibling uuid + AUTOFIX on => backfill_payload_from_sibling applied, digest reports it, no escalation', async () => {
    seedRunaway()
    siblings = [{ application_uuid: 'sib-1' }]
    const h = await drive(true, ['runaway'])
    expect(taskUpdates()).toHaveLength(1)
    expect(taskUpdates()[0]!.text).toMatch(/SET payload/)
    expect(h.digests).toHaveLength(1)
    expect(h.digests[0].applied).toHaveLength(1)
    expect(h.digests[0].applied[0].fix).toBe('backfill_payload_from_sibling')
    expect(h.digests[0].applied[0].rollbackSql).toMatch(/^UPDATE scheduled_tasks SET /)
    expect(h.finalized.map((f) => f.status)).toEqual(['success'])
    expect(escalations).toEqual([])
    qcFake.assertNoUnknown()
  })

  test('two siblings (ambiguous) => proposal only, zero UPDATEs, one unfixable escalation without a second ledger row', async () => {
    seedRunaway()
    siblings = [{ application_uuid: 'sib-1' }, { application_uuid: 'sib-2' }]
    const h = await drive(true, ['runaway'])
    expect(taskUpdates()).toHaveLength(0)
    expect(h.digests[0].applied).toHaveLength(0)
    expect(h.digests[0].findings.length).toBeGreaterThan(0)
    expect(escalations.map((e) => e.reason)).toEqual(['unfixable'])
    expect(escalations[0]!.ctx).toEqual({ ledgerId: 'ev-1' })
  })

  test('AUTOFIX off => proposal only, zero UPDATEs', async () => {
    seedRunaway()
    siblings = [{ application_uuid: 'sib-1' }]
    const h = await drive(false, ['runaway'])
    expect(taskUpdates()).toHaveLength(0)
    expect(h.digests[0].applied).toHaveLength(0)
    expect(escalations.map((e) => e.reason)).toEqual(['unfixable'])
  })

  test('an expensive-prompt task with no detector fix => zero UPDATEs and one escalation', async () => {
    store = { pricey: mk('pricey', { prompt: 'x'.repeat(20_000) }) }
    runs = [okRun('pricey')]
    await drive(true, ['pricey'])
    expect(taskUpdates()).toHaveLength(0)
    expect(escalations.map((e) => e.reason)).toEqual(['unfixable'])
  })
})

describe('invariants across every case', () => {
  test.each([
    ['fix applies', true, [{ application_uuid: 'sib-1' }]],
    ['ambiguous', true, [{ application_uuid: 'a' }, { application_uuid: 'b' }]],
    ['autofix off', false, [{ application_uuid: 'sib-1' }]],
  ] as const)('%s: scope equals the candidates exactly, nothing disabled, no run for the capped task, nothing dispatched', async (_n, autofix, sibs) => {
    seedRunaway()
    siblings = [...sibs]
    const h = await drive(autofix, ['runaway'])
    expect(h.scopes).toEqual([{ taskIds: ['runaway'] }])
    for (const u of taskUpdates()) expect(u.text).not.toMatch(/enabled/i)
    expect(qcFake.state.statements.some((s) => /INSERT INTO scheduled_task_runs/.test(s.text))).toBe(false)
    expect(forbidden).toEqual({ dispatch: 0, inject: 0 })
  })

  test('no QC task seeded => no_qc_task escalation, engine never runs', async () => {
    capFake.state.tasks.length = 0
    const h = await drive(true, ['runaway'])
    expect(escalations.map((e) => e.reason)).toEqual(['no_qc_task'])
    expect(h.scopes).toEqual([])
  })

  test('the claimed run id is written back to the ledger row', async () => {
    seedRunaway()
    capFake.state.ledger.push({ id: 'ev-1', user_id: USER, qc_run_id: null })
    await drive(true, ['runaway'])
    expect(capFake.state.ledger[0]!.qc_run_id).toBe('run-1')
  })
})
