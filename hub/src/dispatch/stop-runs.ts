// STOP-01 (Milestone GOV): interrupt automated turns that are already running.
//
// The stop switch only refuses NEW work. This is the separate, confirmed second step: for runs the
// switch now covers, send the same `cancel` frame the chat's stop button sends, record the run as
// stopped, and leave the session open.
//
// Only runs the hub dispatched from a machine gate list are candidates, so a prompt a person typed
// is never one. A candidate is still left running when a person is using that session:
//   - it is a terminal session,
//   - a person sent it a message after the run started, or
//   - it was already busy with a person's message when the run started (the interrupt would hit
//     that turn instead).

import { sql } from '../db/postgres.ts'
import { getSessionRunnerType } from '../db/dal.ts'
import { getChannel } from '../ws/registry.ts'
import { isAutomationHalted } from './automation-controls.ts'
import { listArmedMachineRuns, stopArmedRun, type ArmedRun } from './pipeline.ts'

export const STOP_REASON = 'stopped_by_owner'
/** Allowance for the gap between the hub noting the start and the database clock being read. */
const CLOCK_SLACK_S = 2
/** A message still unanswered after this long is no longer a turn in progress. */
const UNANSWERED_WINDOW_S = 3600

export type LeftReason = 'in_use' | 'terminal' | 'offline'

export interface RunningRun {
  session_id: string
  session_name: string | null
  task_name: string | null
  /** null = this run can be stopped. */
  left: LeftReason | null
}

export interface StopRunsDeps {
  isHalted: (userId: string, sessionId: string) => Promise<boolean>
  /** Is a person using this session, or was it busy with their message when the run started? */
  inUse: (run: ArmedRun) => Promise<boolean>
  runnerType: (run: ArmedRun) => Promise<string>
  /** Send the cancel frame. false = it did not go out. */
  cancel: (sessionId: string) => boolean
  isOnline: (sessionId: string) => boolean
  names: (run: ArmedRun) => Promise<{ session_name: string | null; task_name: string | null }>
  record: (run: ArmedRun) => Promise<void>
}

const taskId = (run: ArmedRun): string | null =>
  run.counterKey?.startsWith('task:') ? run.counterKey.slice('task:'.length) : null

/** Every dispatched prompt stores one `user` message, so a second one is somebody else's. */
export async function sessionInUse(run: ArmedRun, now: number = Date.now()): Promise<boolean> {
  const age = (now - run.startedAt) / 1000 + CLOCK_SLACK_S
  const rows = await sql<{ during: number; waiting: boolean }[]>`
    WITH start AS (SELECT now() - make_interval(secs => ${age}) AS at),
    before AS (
      SELECT m.role, m.status, m.created_at FROM messages m, start
       WHERE m.session_id = ${run.sessionId} AND m.created_at < start.at
       ORDER BY m.created_at DESC, m.seq DESC LIMIT 1
    )
    SELECT
      (SELECT COUNT(*)::int FROM messages m, start
        WHERE m.session_id = ${run.sessionId} AND m.role = 'user' AND m.created_at >= start.at) AS during,
      EXISTS (
        SELECT 1 FROM before b, start
         WHERE b.created_at > start.at - make_interval(secs => ${UNANSWERED_WINDOW_S})
           AND (b.status = 'streaming' OR b.role = 'user')
           -- the message of a run we stopped earlier is not waiting for anyone
           AND NOT EXISTS (
             SELECT 1 FROM automation_stopped_runs x
              WHERE x.session_id = ${run.sessionId} AND x.stopped_at >= b.created_at
           )
      ) AS waiting
  `
  return (rows[0]?.during ?? 0) > 1 || rows[0]?.waiting === true
}

const prodDeps: StopRunsDeps = {
  isHalted: async (userId, sessionId) => (await isAutomationHalted({ userId, sessionId })).halted,
  inUse: (run) => sessionInUse(run),
  runnerType: (run) => getSessionRunnerType(run.sessionId, run.userId),
  isOnline: (sessionId) => (getChannel(sessionId)?.ws as { readyState?: number } | undefined)?.readyState === 1,
  cancel: (sessionId) => {
    const channel = getChannel(sessionId)
    if (!channel) return false
    try {
      // Bun returns 0 when the frame was dropped.
      return (channel.ws.send(JSON.stringify({ type: 'cancel', session_id: sessionId })) as unknown) !== 0
    } catch {
      return false
    }
  },
  names: async (run) => {
    const rows = await sql<{ session_name: string | null; task_name: string | null }[]>`
      SELECT (SELECT name FROM sessions WHERE id = ${run.sessionId} AND user_id::text = ${run.userId}) AS session_name,
             (SELECT name FROM scheduled_tasks WHERE id = ${taskId(run)} AND user_id::text = ${run.userId}) AS task_name
    `
    return rows[0] ?? { session_name: null, task_name: null }
  },
  record: async (run) => {
    await sql`
      INSERT INTO automation_stopped_runs (user_id, session_id, task_id, run_token)
      VALUES (${run.userId}, ${run.sessionId}, ${taskId(run)}, ${run.token})
    `
  },
}

/** Why a covered run is left alone, or null to stop it. A failed lookup leaves it running. */
async function whyLeft(run: ArmedRun, deps: StopRunsDeps): Promise<LeftReason | null> {
  try {
    if ((await deps.runnerType(run)) !== 'stream-json') return 'terminal'
    if (await deps.inUse(run)) return 'in_use'
  } catch (err: any) {
    console.warn(`[stop-runs] could not check session=${run.sessionId}: ${err?.message ?? err}`)
    return 'in_use'
  }
  return deps.isOnline(run.sessionId) ? null : 'offline'
}

/** The caller's automated runs in progress that the stop switch covers right now. */
async function coveredRuns(userId: string, deps: StopRunsDeps): Promise<ArmedRun[]> {
  const out: ArmedRun[] = []
  for (const run of listArmedMachineRuns(userId)) {
    if (await deps.isHalted(userId, run.sessionId)) out.push(run)
  }
  return out
}

async function describe(run: ArmedRun, left: LeftReason | null, deps: StopRunsDeps): Promise<RunningRun> {
  const names = await deps.names(run).catch(() => ({ session_name: null, task_name: null }))
  return { session_id: run.sessionId, ...names, left }
}

export async function listRunningRuns(userId: string, overrides: Partial<StopRunsDeps> = {}): Promise<RunningRun[]> {
  const deps = { ...prodDeps, ...overrides }
  const out: RunningRun[] = []
  for (const run of await coveredRuns(userId, deps)) out.push(await describe(run, await whyLeft(run, deps), deps))
  return out
}

export async function stopRunningRuns(
  userId: string,
  overrides: Partial<StopRunsDeps> = {},
): Promise<{ stopped: RunningRun[]; left: RunningRun[] }> {
  const deps = { ...prodDeps, ...overrides }
  const stopped: RunningRun[] = []
  const left: RunningRun[] = []
  for (const run of await coveredRuns(userId, deps)) {
    const why = await whyLeft(run, deps)
    if (why) {
      left.push(await describe(run, why, deps))
      continue
    }
    const outcome = await stopArmedRun(run, STOP_REASON, () => deps.cancel(run.sessionId))
    if (outcome === 'finished') continue
    if (outcome === 'send_failed') {
      left.push(await describe(run, 'offline', deps))
      continue
    }
    await deps.record(run).catch((err: any) => {
      console.error(`[stop-runs] receipt not written session=${run.sessionId} token=${run.token}: ${err?.message ?? err}`)
    })
    stopped.push(await describe(run, null, deps))
  }
  return { stopped, left }
}
