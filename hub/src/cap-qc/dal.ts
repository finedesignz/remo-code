// PTYCAP-09 cap-qc database access. Every function takes the postgres.js client as a
// parameter (tagged-template callable) so tests inject a fake and this module has no
// static dependency on the pool. All statements are parameterized and user-scoped.

export type Db = (strings: TemplateStringsArray, ...values: any[]) => PromiseLike<any[]>

/** Lazily resolve the real client (kept out of the static import graph). */
export async function defaultDb(): Promise<Db> {
  return (await import('../db/postgres.ts')).sql as unknown as Db
}

export interface SpendRow {
  task_id: string
  session_id: string
  tokens: number
  total: number
}

/**
 * Per-session token spend (all four buckets, matching getTodayTokenTotal) over the window,
 * joined to the ONE enabled attributable task bound to that session. Sessions bound to more
 * than one candidate task are ambiguous and dropped (never guess). Highest spend first.
 */
export async function topSpendersByTask(db: Db, userId: string, since: Date, limit: number): Promise<SpendRow[]> {
  const rows = await db`
    WITH spend AS (
      SELECT session_id,
             SUM(input_tokens + output_tokens + cache_creation_input_tokens + cache_read_input_tokens)::bigint AS tokens
        FROM token_usage
       WHERE user_id = ${userId} AND created_at >= ${since} AND session_id IS NOT NULL
       GROUP BY session_id
    ), tot AS (
      SELECT COALESCE(SUM(input_tokens + output_tokens + cache_creation_input_tokens + cache_read_input_tokens), 0)::bigint AS total
        FROM token_usage
       WHERE user_id = ${userId} AND created_at >= ${since}
    ), bound AS (
      SELECT st.session_id, MIN(st.id) AS task_id, COUNT(*) AS n
        FROM scheduled_tasks st
       WHERE st.user_id = ${userId}
         AND st.enabled = true
         AND st.task_type NOT IN ('task_qc', 'orchestrator')
         AND st.name NOT LIKE '\\_\\_internal\\_%'
       GROUP BY st.session_id
    )
    SELECT b.task_id, s.session_id, s.tokens, tot.total
      FROM spend s
      JOIN bound b ON b.session_id = s.session_id AND b.n = 1
      CROSS JOIN tot
     ORDER BY s.tokens DESC
     LIMIT ${limit}`
  return rows.map((r: any) => ({
    task_id: String(r.task_id),
    session_id: String(r.session_id),
    tokens: Number(r.tokens),
    total: Number(r.total),
  }))
}

// ── claim + budget (AR-2, AR-3) ──────────────────────────────────────────────

export type BeginDb = Db & { begin<T>(fn: (tx: Db) => Promise<T>): Promise<T> }

export async function defaultBeginDb(): Promise<BeginDb> {
  return (await import('../db/postgres.ts')).sql as unknown as BeginDb
}

export type ClaimResult =
  | { kind: 'claimed'; eventId: string; bucket: string }
  | { kind: 'deduped' }
  | { kind: 'no_budget'; reason: 'over_cap_qc_daily_runs' }

/**
 * ONE transaction under a per-user advisory lock. The window bucket and the rolling-24h cutoff
 * are derived from the POSTGRES clock inside the transaction (clock_timestamp(), read after the
 * lock is held), never from the app clock, so app/DB skew cannot reopen the budget. Existing claim for the PK => deduped (no
 * write); rolling-24h claim count >= ceiling => no_budget (ceiling 0 always refuses); else
 * INSERT ... ON CONFLICT DO NOTHING RETURNING (no row => deduped). Losers write nothing.
 */
export async function claimQcRunTx(
  db: BeginDb,
  a: { userId: string; cap: string; taskKey: string; windowMs: number; ceiling: number; eventId: string },
): Promise<ClaimResult> {
  return await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'capqc:' + a.userId})::bigint)`
    const clock = await tx`
      SELECT floor(extract(epoch FROM clock_timestamp()) * 1000 / ${a.windowMs})::bigint::text AS bucket`
    const bucket = String(clock[0]?.bucket)
    const existing = await tx`
      SELECT 1 AS one FROM cap_qc_claims
       WHERE user_id = ${a.userId} AND cap = ${a.cap} AND task_key = ${a.taskKey} AND window_bucket = ${bucket}
       LIMIT 1`
    if (existing.length > 0) return { kind: 'deduped' } as const
    const counted = await tx`
      SELECT COUNT(*)::int AS n FROM cap_qc_claims WHERE user_id = ${a.userId} AND created_at >= clock_timestamp() - interval '24 hours'`
    if (Number(counted[0]?.n ?? 0) >= a.ceiling) return { kind: 'no_budget', reason: 'over_cap_qc_daily_runs' } as const
    const inserted = await tx`
      INSERT INTO cap_qc_claims (user_id, cap, task_key, window_bucket, event_id, created_at)
      VALUES (${a.userId}, ${a.cap}, ${a.taskKey}, ${bucket}, ${a.eventId}, clock_timestamp())
      ON CONFLICT DO NOTHING
      RETURNING event_id`
    if (inserted.length === 0) return { kind: 'deduped' } as const
    return { kind: 'claimed', eventId: a.eventId, bucket } as const
  })
}

// ── ledger (append-only audit; qc_run_id back-fill only) ─────────────────────

export interface LedgerRow {
  id: string
  user_id: string
  cap: string
  origin: string
  task_id: string | null
  session_id: string | null
  top_spender_task_id: string | null
  share_pct: number | null
  window_bucket: string
  disposition: string
}

export async function insertLedger(db: Db, r: LedgerRow): Promise<void> {
  await db`
    INSERT INTO cap_hit_events (id, user_id, cap, origin, task_id, session_id, top_spender_task_id, share_pct, window_bucket, disposition)
    VALUES (${r.id}, ${r.user_id}, ${r.cap}, ${r.origin}, ${r.task_id}, ${r.session_id}, ${r.top_spender_task_id}, ${r.share_pct}, ${r.window_bucket}, ${r.disposition})`
}

export async function setLedgerRun(db: Db, userId: string, id: string, qcRunId: string): Promise<void> {
  await db`UPDATE cap_hit_events SET qc_run_id = ${qcRunId} WHERE id = ${id} AND user_id = ${userId}`
}

export async function setLedgerDisposition(db: Db, userId: string, id: string, disposition: string): Promise<void> {
  await db`UPDATE cap_hit_events SET disposition = ${disposition} WHERE id = ${id} AND user_id = ${userId}`
}

// ── lookups used by the runner / escalation ──────────────────────────────────

export async function findQcTaskId(db: Db, userId: string): Promise<string | null> {
  const rows = await db`SELECT id FROM scheduled_tasks WHERE user_id = ${userId} AND task_type = 'task_qc' AND enabled = true ORDER BY created_at ASC LIMIT 1`
  return rows[0]?.id ? String(rows[0].id) : null
}

/** true when the QC task still has a non-terminal run (mirrors the claimTaskQcRun open-run probe). */
export async function hasOpenQcRun(db: Db, taskId: string): Promise<boolean> {
  const rows = await db`
    SELECT id FROM scheduled_task_runs
     WHERE task_id = ${taskId} AND status IN ('running', 'pending', 'in_flight')
       AND finished_at IS NULL AND completed_at IS NULL
     LIMIT 1`
  return rows.length > 0
}

export async function userEmailAndTz(db: Db, userId: string): Promise<{ email: string | null; timezone: string }> {
  const rows = await db`SELECT email, timezone FROM users WHERE id = ${userId} LIMIT 1`
  return { email: rows[0]?.email ? String(rows[0].email) : null, timezone: rows[0]?.timezone ? String(rows[0].timezone) : 'UTC' }
}

/** Atomic throttle upsert: true => this caller won the slot and should send. */
export async function tryEscalationSlot(db: Db, userId: string, cap: string, now: Date, cutoff: Date): Promise<boolean> {
  const rows = await db`
    INSERT INTO cap_qc_escalations (user_id, cap, last_sent_at) VALUES (${userId}, ${cap}, ${now})
    ON CONFLICT (user_id, cap) DO UPDATE SET last_sent_at = ${now}
      WHERE cap_qc_escalations.last_sent_at < ${cutoff}
    RETURNING user_id`
  return rows.length > 0
}

/**
 * Best-effort, compare-and-set: make the slot re-claimable after a failed send ONLY if it still
 * carries the timestamp this caller claimed. A later winner's slot is never released.
 */
export async function releaseEscalationSlot(db: Db, userId: string, cap: string, claimedAt: Date): Promise<void> {
  await db`UPDATE cap_qc_escalations SET last_sent_at = to_timestamp(0) WHERE user_id = ${userId} AND cap = ${cap} AND last_sent_at = ${claimedAt}`
}
