// A one-time work item (an inbound client email) held back by the kill switch must survive until
// release: the work reaper leaves it alone, and a halt that lands after the claim re-arms its task.
// Real Postgres; skips only when REMO_E2E_DB_URL is unset.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

maybeDescribe('deferred work e2e', () => {
  let h: Harness
  let reapStaleWork: typeof import('../../src/work/reaper.ts').reapStaleWork
  let dispatchWork: typeof import('../../src/work/dispatch.ts').dispatchWork
  let claimOnceTask: typeof import('../../src/db/scheduled-tasks-dal.ts').claimOnceTask
  let getGraceBuffer: typeof import('../../src/dispatch/grace.ts').getGraceBuffer
  let verifyingNow: Set<string>
  let registerChannel: typeof import('../../src/ws/registry.ts').registerChannel
  let unregisterChannel: typeof import('../../src/ws/registry.ts').unregisterChannel
  let onSessionReply: typeof import('../../src/dispatch/pipeline.ts').onSessionReply

  /** A work_runs row aged `ageMin`, with its one-time task unless `task` is 'none'. */
  async function seed(ageMin: number, task: 'waiting' | 'claimed' | 'none', claimedMinAgo = 0) {
    const { sql, userId, sessionId } = h
    const [w] = await sql<{ id: string }[]>`
      INSERT INTO work_runs (user_id, session_id, repo_ident, site_key, request_text, prompt, nonce, status, created_at)
      VALUES (${userId}, ${sessionId}, 'github://acme/site', 'main', 'r', 'p', ${crypto.randomUUID()}, 'queued',
              now() - ${ageMin} * interval '1 minute')
      RETURNING id`
    let taskId: string | null = null
    if (task !== 'none') {
      const [t] = await sql<{ id: string }[]>`
        INSERT INTO scheduled_tasks (user_id, session_id, name, cron_expression, prompt, task_type, schedule_kind, run_at, payload)
        VALUES (${userId}, ${sessionId}, 'work', '', '', 'work', 'once', now() - ${ageMin} * interval '1 minute',
                ${sql.json({ work_id: w!.id })})
        RETURNING id`
      taskId = t!.id
      if (task === 'claimed') {
        await claimOnceTask(taskId)
        await sql`UPDATE scheduled_tasks SET payload = payload
          || jsonb_build_object('completed_at', to_jsonb(now() - ${claimedMinAgo} * interval '1 minute'))
          WHERE id = ${taskId}`
      }
    }
    return { workId: w!.id, taskId }
  }

  const status = async (id: string) =>
    (await h.sql<{ status: string }[]>`SELECT status FROM work_runs WHERE id = ${id}`)[0]!.status
  const enabled = async (id: string) =>
    (await h.sql<{ enabled: boolean }[]>`SELECT enabled FROM scheduled_tasks WHERE id = ${id}`)[0]!.enabled

  const dispatch = (workId: string) =>
    dispatchWork({
      workId, userId: h.userId, apiKeyId: null, sessionId: h.sessionId,
      repoIdent: 'github://acme/site', nonce: 'n', prompt: 'p',
      site: { id: 's', site_dir: 'sites/x', default_branch: 'main' } as any,
      projectDir: '/tmp/x', supervisorId: null, branch: 'work/n',
    })

  const engage = () => h.sql`
    INSERT INTO automation_kill_switch (scope, user_id, engaged, engaged_by)
    VALUES ('user', ${h.userId}, true, ${h.userId})`

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    process.env.REMO_WORK_MAX_PER_HOUR = '0' // the seeded rows would trip the intake rate gate
    h = await setupHarness()
    await h.sql`INSERT INTO work_repo_allowlist (user_id, repo_ident) VALUES (${h.userId}, 'github://acme/site')`
    ;({ reapStaleWork } = await import('../../src/work/reaper.ts'))
    ;({ dispatchWork } = await import('../../src/work/dispatch.ts'))
    ;({ claimOnceTask } = await import('../../src/db/scheduled-tasks-dal.ts'))
    ;({ getGraceBuffer } = await import('../../src/dispatch/grace.ts'))
    ;({ verifyingNow } = await import('../../src/work/verifying.ts'))
    ;({ registerChannel, unregisterChannel } = await import('../../src/ws/registry.ts'))
    ;({ onSessionReply } = await import('../../src/dispatch/pipeline.ts'))
  }, 60_000)

  beforeEach(async () => {
    await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${h.userId}`
  })

  afterAll(async () => {
    if (!h) return
    await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${h.userId}`
    await h.sql`DELETE FROM work_runs WHERE user_id = ${h.userId}`
    await h.sql`DELETE FROM work_repo_allowlist WHERE user_id = ${h.userId}`
    await teardownHarness(h)
  })

  test('a work item still waiting for its one-time task is never timed out', async () => {
    const { workId } = await seed(600, 'waiting')
    expect(await reapStaleWork()).not.toContain(workId)
    expect(await status(workId)).toBe('queued')
  })

  test('the ceiling runs from the claim, not from when the email arrived', async () => {
    const fresh = await seed(600, 'claimed', 1)
    const stuck = await seed(600, 'claimed', 46)
    const bare = await seed(46, 'none')
    const reaped = await reapStaleWork()
    expect(reaped).not.toContain(fresh.workId)
    expect(reaped).toContain(stuck.workId)
    expect(reaped).toContain(bare.workId)
  })

  test('a halt after the claim keeps the item queued and re-arms its task', async () => {
    const { workId, taskId } = await seed(5, 'claimed')
    await engage()
    expect(await dispatch(workId)).toEqual({ kind: 'skipped', reason: 'automation_halted:user', deferred: true })
    expect(await status(workId)).toBe('queued')
    expect(await enabled(taskId!)).toBe(true)
    // A second refusal (a grace replay, a promoted waiter) must not finalize it either.
    await dispatch(workId)
    expect(await status(workId)).toBe('queued')
  })

  test('a claimed item not sent yet is held, not timed out, while halted', async () => {
    const { workId, taskId } = await seed(600, 'claimed', 46)
    await engage()
    expect(await reapStaleWork()).not.toContain(workId)
    expect(await status(workId)).toBe('queued')
    expect(await enabled(taskId!)).toBe(true)
  })

  test('a parked item whose wait lapses while halted is held, not skipped', async () => {
    const { workId, taskId } = await seed(5, 'claimed')
    const grace = getGraceBuffer()
    // No agent is connected, so the item parks. Then the switch engages and the wait lapses.
    expect(await dispatch(workId)).toEqual({ kind: 'queued' })
    await engage()
    const realNow = Date.now
    Date.now = () => realNow() + 11 * 60_000
    try {
      grace._sweepNow()
      for (let i = 0; i < 50 && !(await enabled(taskId!)); i++) await new Promise((r) => setTimeout(r, 20))
    } finally {
      Date.now = realNow
    }
    expect(await enabled(taskId!)).toBe(true)
    expect(await status(workId)).toBe('queued')
  }, 60_000)

  const pause = () => new Promise((r) => setTimeout(r, 400))

  test('a lapsed park does not close a row being published', async () => {
    const { workId } = await seed(5, 'claimed')
    const grace = getGraceBuffer()
    expect(await dispatch(workId)).toEqual({ kind: 'queued' })
    expect(grace._pendingCount(h.sessionId)).toBe(1) // parked, not waiting behind a run
    await h.sql`UPDATE work_runs SET status = 'verifying' WHERE id = ${workId}`
    const realNow = Date.now
    Date.now = () => realNow() + 11 * 60_000
    try {
      grace._sweepNow()
      await pause()
    } finally {
      Date.now = realNow
    }
    expect(await status(workId)).toBe('verifying')
  })

  test('a hand-edited claim time on one task does not stop the sweep', async () => {
    const bad = await seed(600, 'claimed')
    await h.sql`UPDATE scheduled_tasks SET payload = payload || '{"completed_at":"nope"}'::jsonb WHERE id = ${bad.taskId}`
    const bare = await seed(46, 'none')
    const reaped = await reapStaleWork()
    expect(reaped).toContain(bad.workId)
    expect(reaped).toContain(bare.workId)
  })

  test('a claim time far in the future does not keep an item open for ever', async () => {
    const { workId } = await seed(600, 'claimed', -10_000)
    expect(await reapStaleWork()).toContain(workId)
  })

  test('releasing a dead session slot does not fail an item being published', async () => {
    const sent: string[] = []
    registerChannel(h.sessionId, h.userId, { send: (m: string) => sent.push(m), close() {}, data: {} } as any)
    try {
      const { workId } = await seed(5, 'claimed')
      expect(await dispatch(workId)).toEqual({ kind: 'dispatched' })
      await h.sql`UPDATE work_runs SET status = 'verifying' WHERE id = ${workId}`
      const { releaseClosedRun } = await import('../../src/dispatch/pipeline.ts')
      expect(await releaseClosedRun(h.sessionId, 'dead_session', { token: workId })).toBe(true)
      expect(await status(workId)).toBe('verifying')
    } finally {
      unregisterChannel(h.sessionId)
    }
  })

  test('a reply being published is not timed out underneath', async () => {
    const { workId } = await seed(46, 'none')
    verifyingNow.add(workId)
    try {
      expect(await reapStaleWork()).not.toContain(workId)
    } finally {
      verifyingNow.delete(workId)
    }
    expect(await reapStaleWork()).toContain(workId)
  })

  test('an item waiting behind a long turn is not timed out, and its clock restarts when sent', async () => {
    const sent: string[] = []
    registerChannel(h.sessionId, h.userId, { send: (m: string) => sent.push(m), close() {}, data: {} } as any)
    try {
      const head = await seed(5, 'claimed')
      const waiter = await seed(5, 'claimed')
      expect(await dispatch(head.workId)).toEqual({ kind: 'dispatched' })
      expect(await dispatch(waiter.workId)).toEqual({ kind: 'queued' })
      // Both were claimed long ago; the first has also been running for that long.
      await h.sql`UPDATE scheduled_tasks SET payload = payload
        || jsonb_build_object('completed_at', to_jsonb(now() - interval '2 hours'))
        WHERE id IN (${head.taskId!}, ${waiter.taskId!})`
      await h.sql`UPDATE work_runs SET created_at = now() - interval '2 hours' WHERE id IN (${head.workId}, ${waiter.workId})`
      await engage() // a held waiter is not re-armed while the pipeline still has it
      const reaped = await reapStaleWork()
      expect(reaped).not.toContain(waiter.workId)
      expect(reaped).not.toContain(head.workId) // sent a moment ago
      expect(await enabled(waiter.taskId!)).toBe(false)
      await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${h.userId}`
      await onSessionReply(h.sessionId, 'done')
      await new Promise((r) => setTimeout(r, 300))
      expect(sent.filter((m) => m.includes('user_message'))).toHaveLength(2)
      expect(await reapStaleWork()).not.toContain(waiter.workId)
      expect(await status(waiter.workId)).toBe('dispatched')
      await h.sql`UPDATE work_runs SET dispatched_at = now() - interval '46 minutes' WHERE id = ${waiter.workId}`
      expect(await reapStaleWork()).toContain(waiter.workId)
      await onSessionReply(h.sessionId, 'done')
    } finally {
      unregisterChannel(h.sessionId)
    }
  })

  test('an item that has waited longer than a day is timed out and never sent', async () => {
    const sent: string[] = []
    registerChannel(h.sessionId, h.userId, { send: (m: string) => sent.push(m), close() {}, data: {} } as any)
    try {
      const head = await seed(5, 'claimed')
      const waiter = await seed(25 * 60, 'claimed', 25 * 60)
      expect(await dispatch(head.workId)).toEqual({ kind: 'dispatched' })
      expect(await dispatch(waiter.workId)).toEqual({ kind: 'queued' })
      expect(await reapStaleWork()).toContain(waiter.workId)
      await onSessionReply(h.sessionId, 'done')
      await new Promise((r) => setTimeout(r, 300))
      expect(sent.filter((m) => m.includes('user_message'))).toHaveLength(1)
    } finally {
      unregisterChannel(h.sessionId)
    }
  })

  test('a waiter whose item closed while it queued is never sent', async () => {
    const sent: string[] = []
    registerChannel(h.sessionId, h.userId, { send: (m: string) => sent.push(m), close() {}, data: {} } as any)
    try {
      const head = await seed(5, 'claimed')
      const waiter = await seed(5, 'claimed')
      expect(await dispatch(head.workId)).toEqual({ kind: 'dispatched' })
      expect(await dispatch(waiter.workId)).toEqual({ kind: 'queued' })
      await h.sql`UPDATE work_runs SET status = 'timeout' WHERE id = ${waiter.workId}`
      await onSessionReply(h.sessionId, 'done')
      await new Promise((r) => setTimeout(r, 200))
      expect(sent.filter((m) => m.includes('user_message'))).toHaveLength(1)
    } finally {
      unregisterChannel(h.sessionId)
    }
  })

  test('a halted second attempt leaves an already sent item alone', async () => {
    const { workId, taskId } = await seed(5, 'claimed')
    // The second attempt read `queued`; another one sent the item before its gates ran.
    await h.sql`UPDATE work_runs SET status = 'dispatched' WHERE id = ${workId}`
    const { deferWork, finalizeWork } = await import('../../src/db/work-dal.ts')
    expect(await deferWork(workId, h.userId)).toBe(false)
    expect(await finalizeWork(workId, 'skipped', { reason: 'automation_halted:user' }, 'queued')).toBe(false)
    expect(await status(workId)).toBe('dispatched')
    expect(await enabled(taskId!)).toBe(false)
  })

  test('a row sent while deferWork runs keeps its task off', async () => {
    const { workId, taskId } = await seed(5, 'claimed')
    const { deferWork } = await import('../../src/db/work-dal.ts')
    let deferred!: Promise<boolean>
    await h.sql.begin(async (tx) => {
      await tx`UPDATE work_runs SET status = 'dispatched' WHERE id = ${workId}`
      deferred = deferWork(workId, h.userId) // still sees `queued`, then waits for this row
      await pause()
    })
    expect(await deferred).toBe(false)
    expect(await enabled(taskId!)).toBe(false)
  })

  test('an item closed while its message is written is not sent', async () => {
    const sent: string[] = []
    registerChannel(h.sessionId, h.userId, { send: (m: string) => sent.push(m), close() {}, data: {} } as any)
    try {
      const { workId } = await seed(5, 'claimed')
      let dispatched!: Promise<unknown>
      await h.sql.begin(async (tx) => {
        await tx`LOCK TABLE messages IN ACCESS EXCLUSIVE MODE`
        dispatched = dispatch(workId)
        await pause()
        await tx`UPDATE work_runs SET status = 'timeout' WHERE id = ${workId}`
      })
      await dispatched
      expect(sent.filter((m) => m.includes('user_message'))).toHaveLength(0)
      expect(await status(workId)).toBe('timeout')
    } finally {
      unregisterChannel(h.sessionId)
    }
  })

  test('the reaper does not time out a row that moved on since it was loaded', async () => {
    const { workId } = await seed(46, 'none')
    await h.sql`UPDATE work_runs SET status = 'verifying' WHERE id = ${workId}`
    const stale = [{ id: workId, user_id: h.userId, session_id: h.sessionId, status: 'dispatched', created_at_ms: 0, claimed_at: null }]
    expect(await reapStaleWork(Date.now(), { loadOpenWorkRuns: async () => stale })).toEqual([])
    expect(await status(workId)).toBe('verifying')
  })

  test('the reaper does not time out a row re-armed or claimed again since it was loaded', async () => {
    const { loadOpenWorkRuns, deferWork } = await import('../../src/db/work-dal.ts')
    const { workId, taskId } = await seed(600, 'claimed', 46)
    const stale = (await loadOpenWorkRuns()).filter((r) => r.id === workId)
    const sweep = () => reapStaleWork(Date.now(), { loadOpenWorkRuns: async () => stale })

    expect(await deferWork(workId, h.userId)).toBe(true) // re-armed: still `queued`
    expect(await sweep()).toEqual([])
    await claimOnceTask(taskId!) // claimed again, with a new claim time
    expect(await sweep()).toEqual([])
    expect(await status(workId)).toBe('queued')
  })

  test('a halted item with no task to re-arm is still recorded as skipped', async () => {
    const { workId } = await seed(5, 'none')
    await engage()
    await dispatch(workId)
    expect(await status(workId)).toBe('skipped')
  })
})
