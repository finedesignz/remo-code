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
import {
  armedRunByToken,
  closeUnsentRun,
  listArmedMachineRuns,
  lastStoppedReplyAt,
  releaseClosedRun,
  stopArmedRun,
  type ArmedRun,
} from './pipeline.ts'

import { STOP_REASON } from './stop-reason.ts'
export { STOP_REASON }
/** Allowance for the gap between the hub noting the start and the database clock being read. */
const CLOCK_SLACK_S = 2
/** A message still unanswered after this long is no longer a turn in progress. */
const UNANSWERED_WINDOW_S = 3600
/** How far back to count when a reply lands just before the run's prompt: the run it answers may be old. */
const LONG_RUN_WINDOW_S = 6 * 3600
/**
 * A session idle this long, with no other status, is taken to have nothing left queued. Long, because
 * a queued turn sends no status until its first block of output arrives.
 */
const QUIET_IDLE_MS = 10 * 60_000

/** Sessions whose last status was idle, and since when. */
const idleSince = new Map<string, number>()
/** When each session was last seen idle and quiet: every turn sent before then is over. */
const quietAt = new Map<string, number>()
/** Safety-check cutoff of the last interrupted turn; never includes messages arriving during the check. */
const settledPromptAt = new Map<string, number>()

/** Every status frame of a session (ws/agent.ts). In memory: after a restart nothing is known. */
export function noteSessionStatus(sessionId: string, state: string): void {
  const now = Date.now()
  const since = idleSince.get(sessionId)
  if (since !== undefined && now - since >= QUIET_IDLE_MS) quietAt.set(sessionId, since)
  if (state !== 'idle') idleSince.delete(sessionId)
  // A repeated idle keeps the first one's time.
  else if (since === undefined) idleSince.set(sessionId, now)
}

export function _resetQuietSessions(): void {
  idleSince.clear()
  quietAt.clear()
  settledPromptAt.clear()
}

export type LeftReason = 'in_use' | 'terminal' | 'offline'

export interface RunningRun {
  session_id: string
  session_name: string | null
  task_name: string | null
  /** null = this run can be stopped. */
  left: LeftReason | null
  /** false = interrupted, but the run could not be written down as stopped. */
  recorded?: boolean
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

/**
 * Every dispatched prompt stores one `user` message and every finished turn one `assistant` message,
 * so a person's turn is still running or queued when (a) a second `user` message arrived after the run
 * started, (b) the latest reply before it is still streaming, however old, or (c) more prompts than
 * finished replies preceded it. Every doubt counts as in use: leaving a run alone is recoverable,
 * interrupting a person is not.
 *
 * (c) looks back an hour, because a cancelled turn never gets a reply. A person queued behind a
 * longer run is older than that, so prompts since the session was last quiet are counted too, and all of
 * the long window while no quiet time is known. A turn cancelled in a session that has not gone quiet
 * since therefore holds Stop for up to 6 hours.
 */
export async function sessionInUse(run: ArmedRun, now: number = Date.now()): Promise<boolean> {
  const age = (now - run.startedAt) / 1000 + CLOCK_SLACK_S
  const quiet = quietAt.get(run.sessionId)
  const quietAge = quiet === undefined ? null : (now - quiet) / 1000
  const settled = settledPromptAt.get(run.sessionId)
  const settledAge = settled === undefined ? null : (now - settled) / 1000
  const replyAt = lastStoppedReplyAt(run.sessionId)
  const replyAge = replyAt === undefined ? null : (now - replyAt) / 1000
  // Separate cutoffs: the interrupted reply settles no prompt written after the interrupt.
  const rows = await sql<{ role: string; status: string; during: boolean; recent: boolean; latest: boolean | null; since_quiet: boolean | null }[]>`
    WITH start AS (SELECT now() - make_interval(secs => ${age}) AS at),
    stopped AS (
      -- The in-memory cutoff precedes the safety check; a receipt may be written much later.
      SELECT COALESCE(now() - make_interval(secs => ${settledAge}::float8), MAX(stopped_at),
                      '-infinity'::timestamptz) AS at
        FROM automation_stopped_runs WHERE session_id = ${run.sessionId}
    ),
    latest_reply AS (
      SELECT m.id FROM messages m, start
       WHERE m.session_id = ${run.sessionId} AND m.role = 'assistant' AND m.created_at < start.at
         AND (m.turn_id IS NULL OR m.turn_id NOT LIKE 'report:%')
       ORDER BY m.created_at DESC, m.seq DESC LIMIT 1
    )
    SELECT m.role, m.status,
           m.created_at >= start.at AS during,
           m.created_at > start.at - make_interval(secs => ${UNANSWERED_WINDOW_S}) AS recent,
           m.id IN (SELECT id FROM latest_reply) AS latest,
           -- Never seen quiet (e.g. since a restart): every prompt in the long window counts.
           COALESCE(m.created_at > now() - make_interval(secs => ${quietAge}::float8), true) AS since_quiet
      FROM messages m, start, stopped
     WHERE m.session_id = ${run.sessionId}
       -- A hub-written report answers no prompt.
       AND (m.turn_id IS NULL OR m.turn_id NOT LIKE 'report:%')
       AND (m.turn_id IS NULL OR m.turn_id NOT LIKE 'unsent:%')
       -- Apply the stop cutoff even inside the two-second start-clock allowance.
       AND m.created_at > stopped.at
       AND (m.role <> 'assistant' OR m.created_at > COALESCE(
         now() - make_interval(secs => ${replyAge}::float8), '-infinity'::timestamptz))
       AND (m.created_at >= start.at
            OR m.created_at > start.at - make_interval(secs => ${LONG_RUN_WINDOW_S})
            OR (m.status = 'streaming' AND m.id IN (SELECT id FROM latest_reply)))
     ORDER BY m.created_at, m.seq
  `
  const count = (sinceQuiet: boolean): boolean => {
    // A reply that precedes every prompt since the start answers the run ahead of this one.
    const firstSince = rows.find((m) => m.during)
    const earlyReply = firstSince?.role === 'assistant'
    let during = 0
    let unanswered = 0
    for (const m of rows) {
      if (!m.during && !m.recent && !m.latest && !earlyReply && !(sinceQuiet && m.since_quiet)) continue
      // A reply landing just before the run's own prompt answers the run ahead of it, even when the
      // clock slack files it under this one.
      if (m.during && !(m.role === 'assistant' && during === 0)) {
        if (m.role === 'user') during += 1
      } else if (m.role === 'assistant' && m.status === 'streaming' && (m.recent || m.latest)) {
        // Older than the window it only counts while it is the latest reply.
        return true
      } else if (m.role === 'user') {
        unanswered += 1
      } else if (m.role === 'assistant' && m.status === 'complete') {
        unanswered = Math.max(0, unanswered - 1)
      }
    }
    return during > 1 || unanswered > 0
  }
  // Counting the older prompts may only add caution, never clear a session the hour's count holds.
  return count(false) || count(true)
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
    const checkedAt = Date.now()
    const why = await whyLeft(run, deps)
    if (why) {
      left.push(await describe(run, why, deps))
      continue
    }
    const outcome = await stopArmedRun(run, STOP_REASON, () => {
      if (!deps.cancel(run.sessionId)) return false
      settledPromptAt.set(run.sessionId, checkedAt)
      return true
    })
    if (outcome === 'finished') continue
    if (outcome === 'send_failed') {
      left.push(await describe(run, 'offline', deps))
      continue
    }
    let recorded = outcome !== 'record_failed'
    await deps.record(run).catch((err: any) => {
      recorded = false
      console.error(`[stop-runs] receipt not written session=${run.sessionId} token=${run.token}: ${err?.message ?? err}`)
    })
    stopped.push({ ...(await describe(run, null, deps)), recorded })
  }
  return { stopped, left }
}

/**
 * A reaper closed this run for taking too long, but its turn still holds the session's slot, so
 * nothing else reaches the session until that is freed.
 *
 * When nobody else is using the session, interrupt the turn first: the slot then frees when the turn
 * ends, so the next run is never handed this one's late reply. Otherwise just free the slot, as the
 * other reapers do. Not an owner stop, so no receipt is written; `settledPromptAt` settles the prompt in
 * memory so that it does not read as a person's unanswered message.
 */
export async function endTimedOutRun(
  token: string,
  reason: string,
  overrides: Partial<StopRunsDeps> = {},
): Promise<void> {
  closeUnsentRun(token)
  const run = armedRunByToken(token)
  if (!run) return
  const deps = { ...prodDeps, ...overrides }
  const checkedAt = Date.now()
  const why = await whyLeft(run, deps)
  // Only when nobody else is using the session (`in_use` is checked before `offline`).
  if (why === null) {
    const outcome = await stopArmedRun(run, reason, () => {
      if (!deps.cancel(run.sessionId)) return false
      settledPromptAt.set(run.sessionId, checkedAt)
      return true
    })
    if (outcome !== 'send_failed') return
  }
  if (why === 'offline' && armedRunByToken(token)) settledPromptAt.set(run.sessionId, checkedAt)
  await releaseClosedRun(run.sessionId, reason, { token: run.token, markFailed: false })
}
