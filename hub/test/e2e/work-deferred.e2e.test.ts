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
    h = await setupHarness()
    ;({ reapStaleWork } = await import('../../src/work/reaper.ts'))
    ;({ dispatchWork } = await import('../../src/work/dispatch.ts'))
    ;({ claimOnceTask } = await import('../../src/db/scheduled-tasks-dal.ts'))
  }, 60_000)

  beforeEach(async () => {
    await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${h.userId}`
  })

  afterAll(async () => {
    if (!h) return
    await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${h.userId}`
    await h.sql`DELETE FROM work_runs WHERE user_id = ${h.userId}`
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
    expect(await dispatch(workId)).toEqual({ kind: 'skipped', reason: 'automation_halted:user' })
    expect(await status(workId)).toBe('queued')
    expect(await enabled(taskId!)).toBe(true)
    // A second refusal (a grace replay, a promoted waiter) must not finalize it either.
    await dispatch(workId)
    expect(await status(workId)).toBe('queued')
  })

  test('a halted item with no task to re-arm is still recorded as skipped', async () => {
    const { workId } = await seed(5, 'none')
    await engage()
    await dispatch(workId)
    expect(await status(workId)).toBe('skipped')
  })
})
