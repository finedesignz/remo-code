/**
 * Milestone once — one-time task SEMANTICS at the dispatcher `fire()` seam.
 *
 * The two claims a one-time task MUST satisfy:
 *   (a) it fires EXACTLY ONCE and then SELF-FINALIZES so it never re-arms
 *       (`finalizeOnceTask` + `registry.unregister` fire; the cron end-bound
 *       machinery — `countFiresForTask` — is NEVER consulted, there is no cron).
 *   (b) it REUSES the existing pipeline, not a fork: the same `fireTask` →
 *       run-row insert → `onRunFinalized`/post-run path a cron task uses.
 *
 * The dispatcher is REAL (that wiring is under test); its DB/threshold/registry/
 * post-run/ws deps are mocked so no Postgres is needed. A cron control proves the
 * once-only bookkeeping does NOT leak onto recurring tasks.
 *
 * Bun mock hygiene (feedback_bun_mock_pollution): afterAll(mock.restore); the QC
 * gate runs each file in its own process.
 */
import { describe, test, expect, beforeEach, afterAll, mock } from 'bun:test'
import { automationControlsLeaf } from './fixtures/automation-controls-leaf.ts'

const state = {
  claimCalls: [] as string[],
  claimResult: true,
  unregistered: [] as string[],
  countFiresCalls: 0,
  runsInserted: [] as any[],
  afterRunCalls: [] as Array<{ taskId: string; status: string }>,
  disableCalls: [] as Array<{ taskId: string; reason: string }>,
  task: null as any,
}

mock.module('../src/db/accounts-dal', () => ({ isAccountDisabled: async () => false }))
mock.module('../src/db/scheduled-tasks-dal.ts', () => ({
  getTaskById: async (_id: string) => state.task,
  insertRunV2: async (input: any) => {
    const run = { id: `run-${state.runsInserted.length + 1}`, ...input }
    state.runsInserted.push(run)
    return run
  },
  updateRunStatus: async () => null,
  setTaskFireTimestamps: async () => {},
  countFiresForTask: async () => { state.countFiresCalls++; return 0 },
  disableTaskWithReason: async (taskId: string, reason: string) => {
    state.disableCalls.push({ taskId, reason })
  },
  // The atomic claim: returns true iff THIS caller won it (row was still enabled).
  claimOnceTask: async (taskId: string) => { state.claimCalls.push(taskId); return state.claimResult },
  rearmOnceTask: async () => false,
}))

// PTYCAP-04-06: dispatcher now consults the kill switch; leaf mock = never halted.
mock.module('../src/dispatch/automation-controls.ts', () => automationControlsLeaf())

// Threshold NOT allowed → fireTask short-circuits into the skipped_quota run row
// BEFORE resolveTargets. This exercises the full "insert run → onRunFinalized"
// reuse path without needing a live target/sender.
mock.module('../src/usage/threshold.ts', () => ({
  checkUserThreshold: async () => ({
    allowed: false, reason: 'five_hour', utilization_pct: 99, threshold_pct: 80,
  }),
}))

mock.module('../src/dispatch/gates.ts', () => ({
  isOverCostCap: async () => false,
}))

mock.module('../src/ws/registry.ts', () => ({
  broadcastScheduledRun: () => {},
  broadcastToUser: () => {},
  broadcastToSubscribers: () => {},
  getChannel: () => null,
}))

// registry.unregister is the "never re-arm" seam for a fired once task.
mock.module('../src/scheduler/registry.ts', () => ({
  unregister: (taskId: string) => { state.unregistered.push(taskId) },
  nextRunFor: () => null,
}))

// post-run afterRun is the shared finalize→action seam. Its being called proves
// the once path reuses the pipeline rather than forking it.
mock.module('../src/scheduler/post-run/dispatcher.ts', () => ({
  afterRun: async (input: any) => {
    state.afterRunCalls.push({ taskId: input.task?.id, status: input.status })
  },
}))

const { fire, runNow } = await import('../src/scheduler/dispatcher.ts')

const baseTask = (over: any = {}) => ({
  id: 'task-once-1',
  user_id: 'user-1',
  session_id: 'sess-1',
  name: 'One-time thing',
  enabled: true,
  task_type: 'dev',
  target_kind: 'session',
  target_id: 'sess-1',
  payload: {},
  timezone: 'UTC',
  schedule_rules: null,
  schedule_kind: 'once',
  run_at: new Date().toISOString(),
  ...over,
})

beforeEach(() => {
  state.claimCalls = []
  state.claimResult = true
  state.unregistered = []
  state.countFiresCalls = 0
  state.runsInserted = []
  state.afterRunCalls = []
  state.disableCalls = []
  state.task = null
})

afterAll(() => mock.restore())

describe('one-time task fire semantics', () => {
  test('(a) a schedule_kind=once task CLAIMS (disable) BEFORE dispatch, and never re-arms', async () => {
    state.task = baseTask()
    await fire('task-once-1')

    // Claimed exactly once — the "never re-arm" guarantee (row is enabled=false
    // before any dispatch), and unregistered.
    expect(state.claimCalls).toEqual(['task-once-1'])
    expect(state.unregistered).toEqual(['task-once-1'])

    // Fired: a run row was inserted (the pipeline ran) AFTER the claim.
    expect(state.runsInserted.length).toBe(1)

    // The cron end-bound machinery is NEVER consulted for a once task.
    expect(state.countFiresCalls).toBe(0)
  })

  test('DOUBLE-FIRE GUARD: a lost claim (already enabled=false — e.g. reboot/2nd fire) dispatches NOTHING', async () => {
    // Simulate the row already claimed by a prior fire (or a concurrent winner):
    // claimOnceTask returns false. The sender/pipeline must NOT run.
    state.claimResult = false
    state.task = baseTask()
    await fire('task-once-1')

    expect(state.claimCalls).toEqual(['task-once-1'])
    expect(state.runsInserted.length).toBe(0)   // ZERO additional dispatch
    expect(state.afterRunCalls.length).toBe(0)
    // Still unregistered (defensive — the stale croner job is torn down).
    expect(state.unregistered).toEqual(['task-once-1'])
  })

  test('(b) the once path REUSES the shared finalize→post-run pipeline (not a fork)', async () => {
    state.task = baseTask()
    await fire('task-once-1')
    // onRunFinalized is dispatched fire-and-forget (void) via a dynamic import;
    // flush the microtask/macrotask queue so afterRun has landed.
    await new Promise((r) => setTimeout(r, 20))
    // onRunFinalized → afterRun fired for THIS task — same seam a cron task uses.
    expect(state.afterRunCalls.length).toBe(1)
    expect(state.afterRunCalls[0].taskId).toBe('task-once-1')
  })

  test('control: a schedule_kind=cron task does NOT claim and DOES evaluate bounds', async () => {
    // A recurring task with a bound rule reaches the cron `countFiresForTask`
    // path and never touches the once claim bookkeeping.
    state.task = baseTask({
      schedule_kind: 'cron',
      run_at: null,
      schedule_rules: [{ interval: 1, unit: 'hours', start_at: new Date().toISOString(), max_runs: 100 }],
    })
    await fire('task-once-1')
    expect(state.claimCalls).toEqual([])       // never claims
    expect(state.unregistered).toEqual([])
    expect(state.countFiresCalls).toBe(1)      // cron bound WAS evaluated
  })

  test('a disabled once task is a no-op (fire returns before claim/dispatch)', async () => {
    state.task = baseTask({ enabled: false })
    await fire('task-once-1')
    expect(state.claimCalls).toEqual([])
    expect(state.runsInserted.length).toBe(0)
  })

  test('runNow over the usage threshold returns the skipped run id, not undefined', async () => {
    // POST /api/scheduled-tasks/:id/run-now reads `res.runIds`; a bare return made it throw.
    state.task = baseTask({ schedule_kind: 'cron', run_at: null })
    const res = await runNow('task-once-1', 'user-1', { isManual: true })
    expect(state.runsInserted[0].status).toBe('skipped_quota')
    expect(res).toEqual({ runIds: ['run-1'] })
  })
})
