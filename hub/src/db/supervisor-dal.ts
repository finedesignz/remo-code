import { sql } from './postgres.ts'

// ── Supervisor capability ─────────────────────────────────────────────────────

export type VerifyApiKeyResult =
  | { ok: true; userId: string; apiKeyId: string }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'revoked' }
  | { ok: false; reason: 'deleted' }
  | { ok: false; reason: 'missing_capability'; have: string[]; need: string }

/**
 * Disambiguated supervisor api-key verification.
 *
 * Returns a discriminated union so callers can log + send a precise reason
 * rather than a generic "auth failed". The legacy single-query (revoked_at IS
 * NULL) collapsed three distinct failure modes (not_found / revoked / missing
 * capability) into one null — making prod auth bugs un-diagnosable.
 *
 * Note: the `api_keys` table does not currently have a `deleted_at` column.
 * The `deleted` reason is reserved in the union for forward compatibility (the
 * column may be added when soft-delete is introduced); for now it is never
 * returned at runtime.
 */
export async function verifyApiKeyWithCapability(
  keyHash: string,
  capability: string,
): Promise<VerifyApiKeyResult> {
  const rows = await sql`
    SELECT id, user_id, capabilities, revoked_at
    FROM api_keys
    WHERE key_hash = ${keyHash}
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = api_keys.user_id AND u.disabled_at IS NOT NULL)
    LIMIT 1
  `
  if (!rows[0]) {
    console.log(`[supervisor-dal] key not_found hash=${keyHash.slice(0,8)}...`)
    return { ok: false, reason: 'not_found' }
  }
  const row = rows[0]
  if (row.revoked_at) {
    console.log(`[supervisor-dal] key revoked id=${row.id.slice(0,8)} revoked_at=${row.revoked_at}`)
    return { ok: false, reason: 'revoked' }
  }
  const caps: string[] = Array.isArray(row.capabilities) ? row.capabilities : []
  // Empty/null caps = legacy keys, treated as all-caps. Non-empty caps must
  // contain the requested capability.
  if (caps.length > 0 && !caps.includes(capability)) {
    console.log(`[supervisor-dal] key missing_capability id=${row.id.slice(0,8)} have=${JSON.stringify(caps)} need=${capability}`)
    return { ok: false, reason: 'missing_capability', have: caps, need: capability }
  }
  console.log(`[supervisor-dal] key ok id=${row.id.slice(0,8)} caps=${JSON.stringify(caps)}`)
  await sql`UPDATE api_keys SET last_used_at = now() WHERE id = ${row.id}`
  return { ok: true, userId: row.user_id as string, apiKeyId: row.id as string }
}

// ── Supervisors ───────────────────────────────────────────────────────────────

export async function upsertSupervisor(args: {
  userId: string
  apiKeyId: string
  hostname: string
  version?: string
  os?: string
  roots: string[]
}) {
  const existing = await sql`SELECT id FROM supervisors WHERE api_key_id = ${args.apiKeyId}`
  if (existing[0]) {
    const updated = await sql`
      UPDATE supervisors
      SET hostname = ${args.hostname},
          version = ${args.version ?? null},
          os = ${args.os ?? null},
          roots = ${args.roots},
          last_seen_at = now()
      WHERE id = ${existing[0].id}
      RETURNING *
    `
    return updated[0]
  }
  const rows = await sql`
    INSERT INTO supervisors (user_id, api_key_id, hostname, version, os, roots)
    VALUES (${args.userId}, ${args.apiKeyId}, ${args.hostname}, ${args.version ?? null}, ${args.os ?? null}, ${args.roots})
    RETURNING *
  `
  return rows[0]
}

/**
 * Stale-row auto-cleanup.
 *
 * Each MSI install/upgrade rotates the api_key → produces a new `supervisors`
 * row for the same physical host. Old rows are never reaped and pile up in
 * Settings → Connections. After every successful hello/auth we delete sibling
 * rows for the same (user_id, hostname) whose last_seen_at is older than the
 * staleness threshold, EXCLUDING the just-connected row (`keepId`).
 *
 * Conservative default: 5 min. Supervisor heartbeats every 30s, so any row
 * with last_seen_at > 5 min is genuinely abandoned. CASCADE FKs on dependent
 * tables (session_runs, supervisor_commands, paused_repos) clean up children.
 *
 * MUST be called AFTER the new supervisor row is upserted — never before —
 * to avoid a race where we delete a sibling and then fail to insert.
 */
export async function cleanupStaleSupervisorRows(
  userId: string,
  hostname: string,
  keepId: string,
  stalenessMinutes = 5,
): Promise<{ deleted_ids: string[] }> {
  const rows = await sql`
    DELETE FROM supervisors
    WHERE user_id = ${userId}
      AND hostname = ${hostname}
      AND id != ${keepId}
      AND last_seen_at < now() - (${stalenessMinutes} || ' minutes')::interval
    RETURNING id
  `
  return { deleted_ids: rows.map((r: any) => r.id as string) }
}

export async function setSupervisorState(supervisorId: string, state: string, currentRunId: string | null = null) {
  await sql`
    UPDATE supervisors SET state = ${state}, current_run_id = ${currentRunId}, last_seen_at = now()
    WHERE id = ${supervisorId}
  `
}

export async function touchSupervisor(supervisorId: string) {
  await sql`UPDATE supervisors SET last_seen_at = now() WHERE id = ${supervisorId}`
}

// ── Phase 04 plan 002: persist host_resources budget snapshot ─────────────────
// Caller MUST pass the WS-authenticated supervisorId — never trust a payload id.
export async function updateSupervisorResources(args: {
  supervisorId: string
  cpuCores: number
  totalMemMb: number
  freeMemMb: number
  concurrencyBudget: number
  budgetSource: 'cgroup_v2' | 'cgroup_v1' | 'host_fallback'
}) {
  const rows = await sql`
    UPDATE supervisors
    SET cpu_cores = ${args.cpuCores},
        total_mem_mb = ${args.totalMemMb},
        free_mem_mb = ${args.freeMemMb},
        concurrency_budget = ${args.concurrencyBudget},
        budget_source = ${args.budgetSource},
        budget_updated_at = now(),
        last_seen_at = now()
    WHERE id = ${args.supervisorId}
    RETURNING id, cpu_cores, total_mem_mb, free_mem_mb,
              concurrency_budget, concurrency_override, budget_source, budget_updated_at
  `
  return rows[0] ?? null
}

// PATCH /api/supervisors/:id/override — hub callers must clamp the value
// to [1, concurrency_budget * 2] BEFORE calling this. Passing null clears.
export async function setSupervisorOverride(args: {
  supervisorId: string
  userId: string
  override: number | null
}) {
  const rows = await sql`
    UPDATE supervisors
    SET concurrency_override = ${args.override}
    WHERE id = ${args.supervisorId} AND user_id = ${args.userId}
    RETURNING id, cpu_cores, total_mem_mb, free_mem_mb,
              concurrency_budget, concurrency_override, budget_source, budget_updated_at
  `
  return rows[0] ?? null
}

// PATCH /api/users/me/preferred-supervisor — caller MUST have already verified
// the supervisor (when non-null) belongs to userId. Passing null clears it.
export async function setPreferredSupervisor(args: {
  userId: string
  supervisorId: string | null
}) {
  const rows = await sql`
    UPDATE users
    SET preferred_supervisor_id = ${args.supervisorId},
        updated_at = now()
    WHERE id = ${args.userId}
    RETURNING id, preferred_supervisor_id
  `
  return rows[0] ?? null
}

export async function listSupervisorsForUser(userId: string) {
  return sql`
    SELECT id, hostname, version, os, roots, state, current_run_id, last_seen_at, created_at
    FROM supervisors WHERE user_id = ${userId}
    ORDER BY last_seen_at DESC
  `
}

export async function getSupervisor(supervisorId: string, userId: string) {
  const rows = await sql`
    SELECT * FROM supervisors WHERE id = ${supervisorId} AND user_id = ${userId}
  `
  return rows[0] ?? null
}

// Phase 12 W2 — update supervisor roots from the web UI. Caller MUST have
// already verified ownership via getSupervisor(). Returns the updated row or
// null if the supervisor disappeared mid-request.
export async function setSupervisorRoots(args: {
  supervisorId: string
  userId: string
  roots: string[]
}) {
  const rows = await sql`
    UPDATE supervisors
    SET roots = ${args.roots}::text[],
        last_seen_at = now()
    WHERE id = ${args.supervisorId} AND user_id = ${args.userId}
    RETURNING id, user_id, hostname, version, os, roots, state, last_seen_at
  `
  return rows[0] ?? null
}

// ── Session runs ──────────────────────────────────────────────────────────────

export async function createRun(args: {
  userId: string
  sessionId: string | null
  supervisorId: string
  repoPath: string
  branch: string | null
  pulled: boolean
  initialPrompt: string | null
  restartOf?: string | null
  restartCount?: number
}) {
  const rows = await sql`
    INSERT INTO session_runs (user_id, session_id, supervisor_id, repo_path, branch, pulled, initial_prompt, restart_of, restart_count)
    VALUES (${args.userId}, ${args.sessionId}, ${args.supervisorId}, ${args.repoPath}, ${args.branch}, ${args.pulled}, ${args.initialPrompt}, ${args.restartOf ?? null}, ${args.restartCount ?? 0})
    RETURNING *
  `
  return rows[0]
}

export async function endRun(
  runId: string,
  exitCode: number | null,
  exitReason: string,
  opts: { releaseSlot?: boolean; supervisorId?: string } = {},
) {
  // With `supervisorId`, only a run that supervisor holds is closed.
  const rows = opts.supervisorId
    ? await sql<{ supervisor_id: string }[]>`
        UPDATE session_runs
        SET ended_at = now(), exit_code = ${exitCode}, exit_reason = ${exitReason}
        WHERE id = ${runId} AND supervisor_id = ${opts.supervisorId}
        RETURNING supervisor_id
      `
    : await sql<{ supervisor_id: string }[]>`
        UPDATE session_runs
        SET ended_at = now(), exit_code = ${exitCode}, exit_reason = ${exitReason}
        WHERE id = ${runId}
        RETURNING supervisor_id
      `
  // A run the HUB closes (dispatch_failed, spawn_on_error_timeout) must also
  // free the supervisor slot it was holding — same guarded release the
  // reconcilers use, so a newer run that already took the slot is untouched.
  // The `supervisor.state` WS handler opts out: it has just written the state
  // the supervisor itself reported (e.g. `crashed` during a restart backoff).
  if (opts.releaseSlot !== false && rows[0]?.supervisor_id) {
    await releaseSupervisorSlotIfClosed(rows[0].supervisor_id, [runId])
  }
}

// User-initiated Disconnect — mark every open run bound to this session ended
// so the supervisor (and the #223 reconcile path) frees the concurrency slot.
// Scoped by user_id (defense in depth). Idempotent: zero open runs → no rows
// touched. Does NOT soft-delete the session (the row is kept so the same
// session_id can be relaunched, resuming history). Returns the count ended.
// Open runs bound to one session (scoped by user_id). Used by orchestrator Stop
// to address each run by its real id on the supervisor that holds it.
export async function listOpenRunsForSession(
  sessionId: string,
  userId: string,
): Promise<Array<{ id: string; supervisor_id: string | null }>> {
  return await sql<{ id: string; supervisor_id: string | null }[]>`
    SELECT id, supervisor_id FROM session_runs
    WHERE session_id = ${sessionId} AND user_id = ${userId} AND ended_at IS NULL
  `
}

export async function endOpenRunsForSession(
  sessionId: string,
  userId: string,
  exitReason: string,
): Promise<number> {
  const rows = await sql<{ id: string; supervisor_id: string }[]>`
    UPDATE session_runs
    SET ended_at = COALESCE(ended_at, now()), exit_reason = ${exitReason}
    WHERE session_id = ${sessionId} AND user_id = ${userId} AND ended_at IS NULL
    RETURNING id, supervisor_id
  `
  const bySupervisor = new Map<string, string[]>()
  for (const r of rows) {
    if (!r.supervisor_id) continue
    bySupervisor.set(r.supervisor_id, [...(bySupervisor.get(r.supervisor_id) ?? []), r.id])
  }
  for (const [supervisorId, ids] of bySupervisor) {
    await releaseSupervisorSlotIfClosed(supervisorId, ids)
  }
  return rows.length
}

/**
 * Bundle 3 — zombie-run cleanup. When a supervisor's WebSocket closes, any
 * `session_runs` rows it left open (`ended_at IS NULL`) are unreachable: the
 * runner is gone, no `runner.exit` will ever land. Mark them ended with
 * exit_reason='socket_close' so the UI/scheduler stop treating them as live.
 */
export async function finalizeOpenRunsForSupervisor(supervisorId: string) {
  await sql`
    UPDATE session_runs
    SET ended_at = now(), exit_reason = 'socket_close'
    WHERE supervisor_id = ${supervisorId} AND ended_at IS NULL
  `
}

/**
 * Ghost-run reconciliation. The supervisor's live `session_inventory` push is
 * the authoritative liveness signal — `GET /api/sessions` already folds it into
 * each row's `active` flag, so a session the supervisor is no longer hosting
 * drops out of the Sessions list. But the Connections "running" dot reads
 * `session_runs WHERE ended_at IS NULL` (see `/api/supervisors/:id/active`),
 * which is NOT updated when an individual runner exits while the supervisor
 * socket stays up (CLI crash, idle teardown). The open run row then leaks and
 * the row shows a green "running" dot for a session that no longer exists.
 *
 * On every inventory push, close any open run for this supervisor whose
 * `session_id` is absent from the live set — reconciling both views off the one
 * source of truth. A 30s grace on `started_at` avoids racing a just-created run
 * the supervisor hasn't echoed back into inventory yet (it pushes every ~10s).
 *
 * NULL-`session_id` runs (CRITICAL bug, fixed here). The web "Start ▶" /
 * launch paths reserve a run with `session_id = NULL`. The old predicate was
 * `AND NOT (session_id = ANY($2))`, and in SQL three-valued logic
 * `NULL = ANY('{...}')` is NULL ⇒ `NOT NULL` is NULL ⇒ the row NEVER matched and
 * was NEVER reaped. Those rows are open forever, and `sessions/budget.ts` counts
 * every `ended_at IS NULL` run against the supervisor's concurrency cap — so a
 * long-lived supervisor accumulated them until EVERY launch returned
 * `at_capacity` 429 (the "Start button silently does nothing" prod wedge).
 *
 * A NULL `session_id` can never appear in the supervisor's inventory (nothing
 * ever backfills the column), so such a run is orphaned BY CONSTRUCTION once it
 * is past the 30s spawn grace. The NULL-safe predicate below reaps it.
 */
export async function finalizeOrphanedRunsForSupervisor(
  supervisorId: string,
  liveSessionIds: string[],
): Promise<number> {
  const rows = await sql<{ id: string }[]>`
    UPDATE session_runs
    SET ended_at = now(), exit_reason = 'orphaned_no_inventory'
    WHERE supervisor_id = ${supervisorId}
      AND ended_at IS NULL
      AND started_at < now() - interval '30 seconds'
      AND (session_id IS NULL OR NOT (session_id = ANY(${liveSessionIds})))
    RETURNING id
  `
  if (rows.length > 0) {
    await releaseSupervisorSlotIfClosed(supervisorId, rows.map((r) => r.id))
  }
  return rows.length
}

/**
 * Release a supervisor's in-flight slot after one of ITS runs was just closed by
 * a reconciler (finalizeOrphanedRunsForSupervisor / finalizeUnbackedOpenRunsForSupervisor).
 *
 * BUG this fixes: both reconcilers only ever updated `session_runs.ended_at` /
 * `exit_reason` — never `supervisors.state` / `current_run_id`. Normal run
 * completion clears the slot via setSupervisorState (see the `supervisor.state`
 * handler in ws/agent.ts), but a run that ends via the ORPHAN or UNBACKED path
 * never goes through that handler, so the owning supervisor row stays pinned at
 * `state='running'` with a stale `current_run_id` forever — heartbeating
 * normally, but rejecting every future dispatch with `session_busy` against a
 * slot nothing is using. Observed live 2026-09-18 and 2026-09-24 (the latter
 * stranded 23 client annotations, oldest 24 days; restored by a manual row
 * update).
 *
 * SAFETY: only reset a supervisor whose `current_run_id` still equals one of the
 * run ids we just closed — never a blanket "idle after any reconcile". If a new
 * run started on this supervisor between the close and this call, its
 * `current_run_id` has already moved on to that new run's id (set by
 * setSupervisorState when the new run started) and will not appear in
 * `closedRunIds`, so the UPDATE's WHERE clause matches zero rows and the live
 * run's slot is left alone.
 */
export async function releaseSupervisorSlotIfClosed(
  supervisorId: string,
  closedRunIds: string[],
): Promise<boolean> {
  if (closedRunIds.length === 0) return false
  const rows = await sql`
    UPDATE supervisors
    SET state = 'idle', current_run_id = NULL, last_seen_at = now()
    WHERE id = ${supervisorId} AND current_run_id = ANY(${closedRunIds})
    RETURNING id
  `
  return rows.length > 0
}

/** Hard floor on the backstop's min-age, enforced HERE so no caller can bypass it. */
export const SESSION_RUN_MIN_AGE_FLOOR_MS = 60_000

/**
 * Leak backstop for open `session_runs` — reaps ONLY on POSITIVE knowledge that a
 * run is dead, and ONLY within one supervisor's scope.
 *
 * Why the scoping is the whole design. This function has been wrong twice, both
 * times by treating **absence of evidence as evidence of absence**:
 *   1. An age-only predicate killed live long-running builds (a 7h TEAB build is
 *      legitimately old).
 *   2. A global "not in any connected supervisor's inventory" predicate killed live
 *      runs whenever the liveness data was merely MISSING — most brutally right after
 *      a hub restart, when the sweep can fire before any supervisor has reconnected
 *      and pushed inventory (~10s cadence, 15min sweep): the live-set is EMPTY, and
 *      every old open run in the fleet gets closed while its CLI keeps running,
 *      freeing capacity and losing the real exit result.
 *
 * An empty live-set means "I don't know", NOT "nothing is alive". So the caller
 * (`hub/src/sessions/stale-run-reaper.ts`) may only invoke this for a supervisor that
 * is CONNECTED **and has pushed `session_inventory` at least once since boot** — the
 * only condition under which "your session is not in your inventory" actually proves
 * the session is gone. With no such supervisor, the sweep is a NO-OP: a hub that just
 * booted knows nothing and must reap nothing. A DISCONNECTED supervisor's runs are
 * already closed by `finalizeOpenRunsForSupervisor` on socket close — that path exists
 * and is not this one's business.
 *
 * The UPDATE is therefore scoped by `supervisor_id` and never global. Within that
 * scope a run is closed when its session is absent from THAT supervisor's just-pushed
 * inventory AND it is older than `minAgeMs` (a grace covering a spawn in flight).
 *
 * NULL-`session_id` rows (the known leak — they can never appear in ANY inventory)
 * are attributed by their `supervisor_id`, which they always carry (`session_runs.
 * supervisor_id` is NOT NULL; `createRun`/`reserveSessionSlot` always set it). So they
 * are reaped by their OWNING supervisor's sweep — which means they, too, are only
 * touched once that supervisor has proven it is alive and inventorying. A row whose
 * supervisor never reconnects is left alone here and closed by the socket-close path.
 *
 * A run the supervisor still reports as LIVE is NEVER closed here, however old. (If we
 * ever believe such a run is wedged, the correct action is to tell the supervisor to
 * STOP the process — not to abandon the row while the CLI keeps burning tokens.)
 *
 * `minAgeMs` is clamped to SESSION_RUN_MIN_AGE_FLOOR_MS here, IN THE DAL, so no
 * caller — present or future — can turn this into a force-close. Returns ids closed.
 */
export async function finalizeUnbackedOpenRunsForSupervisor(args: {
  supervisorId: string
  liveSessionIds: string[]
  minAgeMs: number
}): Promise<string[]> {
  const effective = Math.max(args.minAgeMs, SESSION_RUN_MIN_AGE_FLOOR_MS)
  const seconds = Math.floor(effective / 1000)
  const rows = await sql<{ id: string }[]>`
    UPDATE session_runs
    SET ended_at = now(), exit_reason = 'no_live_backing'
    WHERE supervisor_id = ${args.supervisorId}
      AND ended_at IS NULL
      AND started_at < now() - make_interval(secs => ${seconds})
      AND (session_id IS NULL OR NOT (session_id = ANY(${args.liveSessionIds})))
    RETURNING id
  `
  const ids = rows.map((r) => r.id)
  if (ids.length > 0) {
    await releaseSupervisorSlotIfClosed(args.supervisorId, ids)
  }
  return ids
}

export async function listRunsForSupervisor(supervisorId: string, userId: string, limit = 50) {
  return sql`
    SELECT * FROM session_runs
    WHERE supervisor_id = ${supervisorId} AND user_id = ${userId}
    ORDER BY started_at DESC
    LIMIT ${limit}
  `
}

// ── GitHub installations ──────────────────────────────────────────────────────

/**
 * Link an installation to an account. A live link held by ANOTHER account is not
 * moved (returns false); a revoked one may be linked again. The one exception: the
 * operator deliberately linking a single id (the GitHub callback) may pass
 * `reclaimFromNonOperator` to take it back from an account that is not an operator.
 * Bulk sync never passes it, so it cannot take another account's installations.
 */
export async function saveGitHubInstallation(args: {
  installationId: number
  userId: string
  accountLogin: string
  accountType: string
  reclaimFromNonOperator?: boolean
}): Promise<boolean> {
  const reclaim = args.reclaimFromNonOperator === true
  const rows = await sql`
    INSERT INTO github_installations (id, user_id, account_login, account_type)
    VALUES (${args.installationId}, ${args.userId}, ${args.accountLogin}, ${args.accountType})
    ON CONFLICT (id) DO UPDATE SET
      user_id = EXCLUDED.user_id,
      account_login = EXCLUDED.account_login,
      account_type = EXCLUDED.account_type,
      revoked_at = NULL
    WHERE github_installations.user_id = EXCLUDED.user_id
       OR github_installations.revoked_at IS NOT NULL
       OR (${reclaim}::boolean AND NOT EXISTS (
             -- the holder is not an operator (same rule as auth/ownership isHubOperator)
             SELECT 1 FROM users u
              WHERE u.id = github_installations.user_id
                AND u.disabled_at IS NULL
                AND (u.role = 'admin' OR (
                      NOT EXISTS (SELECT 1 FROM users a WHERE a.role = 'admin')
                      AND u.id = (SELECT o.id FROM users o ORDER BY o.created_at ASC, o.id ASC LIMIT 1)))
           ))
    RETURNING id
  `
  return rows.length > 0
}

export async function listInstallations(userId: string) {
  return sql`
    SELECT id, account_login, account_type, installed_at
    FROM github_installations
    WHERE user_id = ${userId} AND revoked_at IS NULL
    ORDER BY installed_at DESC
  `
}

// ── Supervisor commands ──────────────────────────────────────────────────────

export async function replaceSupervisorCommands(args: {
  userId: string
  supervisorId: string
  commands: Array<{ kind: string; name: string; description: string | null; source: string; path: string }>
}) {
  await sql`DELETE FROM supervisor_commands WHERE supervisor_id = ${args.supervisorId}`
  if (args.commands.length === 0) return
  // Bulk insert
  for (const c of args.commands) {
    await sql`
      INSERT INTO supervisor_commands (user_id, supervisor_id, kind, name, description, source, path)
      VALUES (${args.userId}, ${args.supervisorId}, ${c.kind}, ${c.name}, ${c.description}, ${c.source}, ${c.path})
    `
  }
}

export async function listCommandsForUser(userId: string) {
  return sql`
    SELECT id, supervisor_id, kind, name, description, source, path, synced_at
    FROM supervisor_commands
    WHERE user_id = ${userId}
    ORDER BY kind, name
  `
}

// ── Paused repos ─────────────────────────────────────────────────────────────
// Pause flag is set on user "Disconnect" so the supervisor never auto-spawns
// (or restart-on-crash respawns) an agent for that repo until the user
// explicitly clicks "Start" again.

export async function addPausedRepo(args: {
  userId: string
  supervisorId: string
  repoPath: string
  reason?: string | null
}) {
  await sql`
    INSERT INTO paused_repos (user_id, supervisor_id, repo_path, paused_reason)
    VALUES (${args.userId}, ${args.supervisorId}, ${args.repoPath}, ${args.reason ?? null})
    ON CONFLICT (user_id, supervisor_id, repo_path)
    DO UPDATE SET paused_at = now(), paused_reason = EXCLUDED.paused_reason
  `
}

export async function removePausedRepo(args: {
  userId: string
  supervisorId: string
  repoPath: string
}) {
  await sql`
    DELETE FROM paused_repos
    WHERE user_id = ${args.userId} AND supervisor_id = ${args.supervisorId} AND repo_path = ${args.repoPath}
  `
}

export async function listPausedRepos(supervisorId: string): Promise<string[]> {
  const rows = await sql`
    SELECT repo_path FROM paused_repos WHERE supervisor_id = ${supervisorId}
  `
  return rows.map((r: any) => r.repo_path as string)
}

export async function isRepoPaused(supervisorId: string, repoPath: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM paused_repos
    WHERE supervisor_id = ${supervisorId} AND repo_path = ${repoPath} LIMIT 1
  `
  return rows.length > 0
}

// Find the supervisor (for a given user) whose roots contain the given repo
// path. Used by sessions.delete to find which supervisor manages a repo.
export async function findSupervisorForRepoPath(userId: string, repoPath: string) {
  // roots is a TEXT[] of parent directories; a repo "belongs" to a supervisor
  // if any root is a prefix of repo_path.
  const rows = await sql`
    SELECT id, roots FROM supervisors WHERE user_id = ${userId}
  `
  for (const r of rows as any[]) {
    const roots = (r.roots || []) as string[]
    for (const root of roots) {
      if (!root) continue
      const norm = root.replace(/[\/\\]+$/, '')
      if (repoPath === norm) continue // root itself, not a repo
      if (repoPath.startsWith(norm + '/') || repoPath.startsWith(norm + '\\')) {
        return r.id as string
      }
    }
  }
  return null
}

export async function getInstallation(installationId: number, userId: string) {
  const rows = await sql`
    SELECT * FROM github_installations
    WHERE id = ${installationId} AND user_id = ${userId} AND revoked_at IS NULL
  `
  return rows[0] ?? null
}
