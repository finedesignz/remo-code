/**
 * Shared orphan-session-resume helper.
 *
 * Two callers:
 *   1. `hub/src/ws/agent.ts` supervisor.hello — resumes orphan runs whose
 *      supervisor just reconnected. (Scope: by supervisor_id.)
 *   2. `hub/src/ws/client.ts` client auth — when a browser connects (page load /
 *      refresh), resume any orphans for that user across any currently-online
 *      supervisor. (Scope: by user_id, picks online supervisor.)
 *
 * Invariants (same for both call paths):
 *
 *  - **`exit_reason='user_stopped'` is sacred.** A session the user explicitly
 *    killed (via Stop button → /api/supervisors/:id/stop or
 *    /api/sessions/:id) is NEVER auto-resumed. The latest `session_runs` row
 *    for the bound session is inspected; if any of its finalized rows carries
 *    `user_stopped`, we skip it.
 *  - **Age cap** — orphans older than 24h are finalized as `stale` and not
 *    replayed (matches agent.ts pre-existing behavior).
 *  - **Restart cap** — `restart_count >= 10` → finalize `max_restarts_exceeded`,
 *    skip replay.
 *  - **Concurrency budget** — every replay goes through `reserveSessionSlot`.
 *    If reservation fails, skip that one and continue with the rest.
 *  - **Errors per orphan are swallowed** — a failed send for one orphan does
 *    not abort the rest of the batch.
 */

import { reserveSessionSlot } from '../sessions/budget'
import { listOnlineSupervisorIdsForUser, getSupervisor } from '../ws/supervisor-registry'
import { getSessionSkipPermissions, getSessionSkipPermissionsByRepo } from '../db/dal'
import { isAutomationHalted } from '../dispatch/automation-controls'

const MAX_RESTART_COUNT = 10

// Exit-reason classification. Anything here = DO NOT resume.
// `user_stopped` is the new sentinel written by the Stop endpoints.
// `replaced` covers explicit operator/agent actions in the supervisor.
const NON_RESUMABLE_EXIT_REASONS = new Set([
  'user_stopped',
  'user_disconnect',
  'replaced',
])

export interface ResumeResult {
  resumed: string[]                  // new_run_id values
  skipped_user_stopped: string[]     // session_id or old run_id
  skipped_no_supervisor: string[]    // session_id or old run_id
  skipped_capacity: string[]
  skipped_max_restarts: string[]
  finalized_stale: string[]
  /** PTYCAP-04-07: orchestrator orphans deferred (row untouched) because automation is halted. */
  skipped_halted: string[]
}

function emptyResult(): ResumeResult {
  return {
    resumed: [],
    skipped_user_stopped: [],
    skipped_no_supervisor: [],
    skipped_capacity: [],
    skipped_max_restarts: [],
    finalized_stale: [],
    skipped_halted: [],
  }
}

interface OrphanRow {
  id: string
  session_id: string | null
  supervisor_id: string | null
  repo_path: string
  branch: string | null
  restart_count: number | null
  started_at: Date
  is_orchestrator: boolean | null
  /** Set for an additional session of a directory; the replay must name it. */
  session_handle?: string | null
}

/**
 * Was the user's most-recent finalized action on this session_id a deliberate
 * `user_stopped`? If so, the orphan must NOT be resumed even if a brand-new
 * open run got reopened by some race (e.g. supervisor re-spawned out of band).
 */
async function lastUserStopped(sql: any, sessionId: string | null): Promise<boolean> {
  if (!sessionId) return false
  const rows = await sql`
    SELECT exit_reason
    FROM session_runs
    WHERE session_id = ${sessionId}
      AND ended_at IS NOT NULL
      AND exit_reason IS NOT NULL
    ORDER BY ended_at DESC
    LIMIT 1
  `
  if (rows.length === 0) return false
  return NON_RESUMABLE_EXIT_REASONS.has(rows[0].exit_reason)
}

/**
 * Sweep + replay a batch of orphans for ONE supervisor on behalf of ONE user.
 *
 * Internal helper shared by `resumeOrphansForSupervisor` (agent.ts path) and
 * `resumeOrphanSessionsForUser` (client.ts path). Returns a partial-result
 * object — callers merge multiple supervisors into one result.
 */
async function resumeOrphansInner(args: {
  sql: any
  userId: string
  supervisorId: string
}): Promise<ResumeResult> {
  const { sql, userId, supervisorId } = args
  const result = emptyResult()

  // 1. Stale-sweep — anything older than 24h on this supervisor, no matter the
  //    exit_reason origin, gets finalized as 'stale' before we look at fresh
  //    orphans. Matches the long-standing agent.ts behavior.
  const staleSweep = await sql`
    UPDATE session_runs
    SET ended_at = now(), exit_reason = 'stale'
    WHERE supervisor_id = ${supervisorId}
      AND ended_at IS NULL
      AND started_at <= now() - interval '24 hours'
    RETURNING id
  `
  for (const r of staleSweep) result.finalized_stale.push(r.id)

  // 2. Fresh orphans — open rows < 24h old. LEFT JOIN sessions so we can detect
  //    orchestrator runs (they need the orchestrator-aware relaunch payload —
  //    key + system prompt — not a plain session.start).
  const orphans: OrphanRow[] = await sql`
    SELECT r.id, r.session_id, r.supervisor_id, r.repo_path, r.branch,
           r.restart_count, r.started_at,
           s.is_orchestrator AS is_orchestrator, s.session_handle AS session_handle
    FROM session_runs r
    LEFT JOIN sessions s ON s.id = r.session_id
    WHERE r.supervisor_id = ${supervisorId}
      AND r.user_id = ${userId}
      AND r.ended_at IS NULL
      AND r.started_at > now() - interval '24 hours'
    ORDER BY r.started_at ASC
  `

  if (orphans.length === 0) return result

  // 3. For each orphan: classify, optionally end + replay.
  for (const o of orphans) {
    // (a) user_stopped guard — the sacred invariant.
    if (await lastUserStopped(sql, o.session_id)) {
      // Finalize the dangling open row so we don't keep reconsidering it.
      await sql`
        UPDATE session_runs
        SET ended_at = now(), exit_reason = 'user_stopped'
        WHERE id = ${o.id}
      `
      result.skipped_user_stopped.push(o.session_id ?? o.id)
      continue
    }

    // (b) restart-count cap.
    if (typeof o.restart_count === 'number' && o.restart_count >= MAX_RESTART_COUNT) {
      await sql`
        UPDATE session_runs
        SET ended_at = now(), exit_reason = 'max_restarts_exceeded'
        WHERE id = ${o.id}
      `
      result.skipped_max_restarts.push(o.id)
      continue
    }

    // (b.1) PTYCAP-04-07 kill-switch deferral (D-09b, panel F-4/S4). ONLY orchestrator
    //       orphans are machine-driven; non-orchestrator orphans are human or machine
    //       and indistinguishable, so they are NEVER deferred (human recovery must not
    //       be blocked). Defer BEFORE the reboot UPDATE below and leave the row OPEN, so
    //       the release-time sweep (api/automation.ts) or the next reconnect resumes it.
    //       Evaluated per orphan with THAT orphan's user and session id, so a
    //       session-scope halt defers only that session. A deferred row younger than 24h
    //       is picked up after release; the 24h stale sweep above still finalizes older ones.
    if (o.is_orchestrator) {
      const halt = await isAutomationHalted({ userId, sessionId: o.session_id ?? undefined })
      if (halt.halted) {
        result.skipped_halted.push(o.id)
        continue
      }
    }

    // (b.2) Without the handle a replay would start the directory's primary session
    //       instead, so a host that cannot take one is left alone.
    if (o.session_handle && !getSupervisor(supervisorId)?.capabilities?.includes('session_handle')) {
      result.skipped_no_supervisor.push(o.id)
      continue
    }

    // (c) End the orphan FIRST so it doesn't count against the cap when we
    //     reserve a slot for its replacement.
    await sql`UPDATE session_runs SET ended_at = now(), exit_reason = 'reboot' WHERE id = ${o.id}`

    // (c.1) Orchestrator runs need the orchestrator-aware relaunch (mint key +
    //       system prompt + the `orchestrator` session.start extension). A plain
    //       session.start would spawn a non-orchestrator Claude in the parent
    //       dir with no hub key. Delegate to the shared `launchOrchestrator`
    //       primitive, which does its own reserveSessionSlot + createRun.
    if (o.is_orchestrator) {
      try {
        const { launchOrchestrator } = await import('./auto-launch')
        const res = await launchOrchestrator({
          userId,
          preferSupervisorId: supervisorId,
          requireEnabled: true, // honour the explicit-disable sentinel + enabled flag
          skipIfRunning: false,
          machine: true, // final halt re-check inside the primitive (PTYCAP-04-07)
        })
        // QC M1/R2: the original was closed above only so launchOrchestrator can reserve its
        // slot (an open run blocks the replacement). launchOrchestrator may fail BEFORE it
        // creates the replacement run row (a halt landing between the two statements, no
        // capacity, no online supervisor, or an internal_error thrown ahead of the
        // transaction), so the orphan is reopened exactly when no open replacement run
        // exists for the session (checked atomically in the UPDATE). send_failed /
        // already_running / disabled are not reopened: send_failed happens after the
        // replacement row exists, and the other two never need the orphan back.
        if (
          !res.ok &&
          (res.reason === 'automation_halted' ||
            res.reason === 'at_capacity' ||
            res.reason === 'no_online_supervisor' ||
            res.reason === 'supervisor_has_no_roots' ||
            res.reason === 'internal_error')
        ) {
          await reopenOrphanIfNoReplacement(sql, o.id, o.session_id, userId)
        }
        if (!res.ok && res.reason === 'automation_halted') {
          result.skipped_halted.push(o.id)
          continue
        }
        if (!res.ok && res.reason === 'disabled') {
          result.skipped_user_stopped.push(o.session_id ?? o.id)
          continue
        }
        if (res.ok) result.resumed.push(res.runId)
        else if (res.reason === 'at_capacity') result.skipped_capacity.push(o.id)
        else result.skipped_no_supervisor.push(o.id)
      } catch (err: any) {
        console.error('[orphan-resume] orchestrator relaunch failed run=' + o.id, err?.message)
        // R2: a throw may precede the replacement run row; do not leave the orphan consumed.
        try {
          await reopenOrphanIfNoReplacement(sql, o.id, o.session_id, userId)
        } catch (reopenErr: any) {
          console.error('[orphan-resume] orphan reopen failed run=' + o.id, reopenErr?.message)
        }
        result.skipped_no_supervisor.push(o.id)
      }
      continue
    }

    // (d) Reserve a slot AND create the new run row atomically inside the
    // FOR-UPDATE tx (closes the over-admission race — see budget.ts).
    const reservation = await reserveSessionSlot(userId, supervisorId, {
      sessionId: o.session_id,
      repoPath: o.repo_path,
      branch: o.branch,
      pulled: false,
      initialPrompt: null,
      restartOf: o.id,
    })
    if (!reservation.ok || !reservation.run) {
      result.skipped_capacity.push(o.id)
      continue
    }

    // (e) Send session.start to the live socket.
    const newRunId = reservation.run.id

    const entry = getSupervisor(supervisorId)
    if (!entry) {
      // Race: supervisor went offline between picking it and sending. Treat as
      // no-supervisor. The new run row is left open; the next reconnect will
      // pick it up via the supervisor.hello path.
      result.skipped_no_supervisor.push(o.id)
      continue
    }

    // An extra session keeps its own permission setting; by path alone the primary's wins.
    const skipPerms = o.session_handle
      ? await getSessionSkipPermissions(o.session_id!, userId)
      : await getSessionSkipPermissionsByRepo(userId, o.repo_path)
    try {
      entry.ws.send(JSON.stringify({
        type: 'session.start',
        req_id: newRunId,
        run_id: newRunId,
        repo_path: o.repo_path,
        branch: o.branch ?? undefined,
        pull: false,
        ...(o.session_handle ? { session_handle: o.session_handle } : {}),
        api_key: '__use_local__',
        hub_url: '__same__',
        dangerously_skip_permissions: skipPerms,
      }))
      result.resumed.push(newRunId)
    } catch (err: any) {
      console.error('[orphan-resume] send failed run=' + newRunId, err?.message)
      result.skipped_no_supervisor.push(o.id)
    }
  }

  return result
}

/**
 * R2: undo the 'reboot' close of an orchestrator orphan iff NO open replacement run exists
 * for its session. The NOT EXISTS is evaluated inside the UPDATE so it is atomic with the
 * reopen: if launchOrchestrator created the replacement row before failing, the orphan stays
 * consumed (two open runs would double-resume); otherwise it is restored so the release-time
 * sweep or the next reconnect resumes it.
 */
async function reopenOrphanIfNoReplacement(sql: any, orphanId: string, sessionId: string | null, userId: string): Promise<void> {
  // QC R4: take the SAME per-user advisory lock launchOrchestrator holds across its
  // find-or-create -> reserve -> createRun transaction. Without it, the NOT EXISTS below can
  // read before a concurrent launch commits its replacement row, and the reopen then lands
  // beside it (two open runs). Under the lock the check and the reopen see a settled state.
  await sql.begin(async (tx: any) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'orchestrator:' + userId})::bigint)`
    await tx`
      UPDATE session_runs SET ended_at = NULL, exit_reason = NULL
      WHERE id = ${orphanId} AND exit_reason = 'reboot'
        AND NOT EXISTS (
          SELECT 1 FROM session_runs r2
          WHERE r2.session_id = ${sessionId} AND r2.ended_at IS NULL AND r2.id <> ${orphanId}
        )
    `
  })
}

/**
 * Supervisor-scoped path — called from agent.ts supervisor.hello.
 *
 * The supervisor just reconnected. Resume all open runs for THIS supervisor.
 */
export async function resumeOrphansForSupervisor(args: {
  userId: string
  supervisorId: string
}): Promise<ResumeResult> {
  const { sql } = await import('../db/postgres')
  return resumeOrphansInner({ sql, userId: args.userId, supervisorId: args.supervisorId })
}

/**
 * PTYCAP-04-07 (panel F-4): which online supervisors to sweep after a kill-switch RELEASE.
 * Global release sweeps every online supervisor (each with its own owner's user id, read from
 * the in-memory registry record); user and session release sweep the releasing owner's
 * supervisors. Event-driven (called by the release route only) - never polled. The registry
 * is imported late so modules that merely import this file do not need the full surface.
 */
export async function listOnlineSupervisorsForRelease(args: {
  scope: 'global' | 'user' | 'session'
  userId: string
}): Promise<Array<{ supervisorId: string; userId: string }>> {
  const reg = await import('../ws/supervisor-registry')
  if (args.scope !== 'global') {
    return reg.listOnlineSupervisorIdsForUser(args.userId).map((supervisorId) => ({ supervisorId, userId: args.userId }))
  }
  const out: Array<{ supervisorId: string; userId: string }> = []
  for (const { id } of reg.listSupervisors()) {
    const entry = reg.getSupervisor(id)
    if (entry) out.push({ supervisorId: id, userId: entry.userId })
  }
  return out
}

// ── Rate-limit: at most one client-driven resume sweep per (userId, 60s). ────
const recentClientResumeAt = new Map<string, number>()
const CLIENT_RESUME_WINDOW_MS = 60_000

/**
 * User-scoped path — called from client.ts on web client auth_ok.
 *
 * The user just connected a browser. Across every supervisor currently online
 * for this user, sweep open runs and resume them. Rate-limited to once per
 * (user, 60s) to avoid spamming supervisors when the user mashes refresh.
 *
 * Returns merged result. `skipped_no_supervisor` here covers the case where
 * NO supervisor is online for the user at all — the function returns early.
 */
export async function resumeOrphanSessionsForUser(userId: string): Promise<ResumeResult> {
  const result = emptyResult()

  // Rate-limit.
  const now = Date.now()
  const last = recentClientResumeAt.get(userId) ?? 0
  if (now - last < CLIENT_RESUME_WINDOW_MS) {
    return result
  }
  recentClientResumeAt.set(userId, now)

  // Pick online supervisors for this user.
  const supervisorIds = listOnlineSupervisorIdsForUser(userId)
  if (supervisorIds.length === 0) {
    // Nothing online → nothing to resume right now. The supervisor.hello path
    // will catch them on reconnect.
    return result
  }

  const { sql } = await import('../db/postgres')

  for (const supervisorId of supervisorIds) {
    try {
      const r = await resumeOrphansInner({ sql, userId, supervisorId })
      result.resumed.push(...r.resumed)
      result.skipped_user_stopped.push(...r.skipped_user_stopped)
      result.skipped_no_supervisor.push(...r.skipped_no_supervisor)
      result.skipped_capacity.push(...r.skipped_capacity)
      result.skipped_max_restarts.push(...r.skipped_max_restarts)
      result.finalized_stale.push(...r.finalized_stale)
      result.skipped_halted.push(...r.skipped_halted)
    } catch (err: any) {
      console.error(`[orphan-resume] sweep failed supervisor=${supervisorId}`, err?.message)
    }
  }

  return result
}

// Test-only: clear the rate-limit map.
export function __resetClientResumeRateLimit() {
  recentClientResumeAt.clear()
}
