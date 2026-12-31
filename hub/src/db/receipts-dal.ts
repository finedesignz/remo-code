/**
 * Receipts: one read-only, newest-first feed of what automation did for an account
 * (Milestone GOV). Nothing is written and nothing new is recorded: every row comes from a
 * ledger that already exists.
 *
 *   turn       automation_inject_ledger 'inject'   every automated turn the hub allowed. A ledger row is a
 *                                                  reservation, not proof of a send: 'allowed' or 'not_sent'
 *   auto_dev   routine_run_log                     auto-dev decisions and their pull requests
 *   heal       heal_events                         self-heal attempts and outcomes
 *   site_work  work_runs                           client-site work (no request text or sender)
 *   task_check task_qc_findings                    scheduled-task problems found or fixed
 *   limit      ledger page/reset rows, cap_hit_events, token_cap_alarms
 *   switch     automation_kill_switch              stops and resumes
 *              automation_stopped_runs             runs in progress that the owner stopped
 *
 * Every branch filters on the caller's user id AND the time window, so the feed is bounded and
 * tenant-scoped at the source. A global stop shows as such, never who did it or why.
 */
import { sql } from './postgres.ts'

export const RECEIPT_KINDS = ['turn', 'auto_dev', 'heal', 'site_work', 'task_check', 'limit', 'switch'] as const
export type ReceiptKind = (typeof RECEIPT_KINDS)[number]

export interface Receipt {
  /** `<source>:<row id>`, unique across kinds. */
  id: string
  kind: ReceiptKind
  /** ISO time with microseconds; also the first half of the page cursor. */
  at: string
  subject: string | null
  status: string | null
  detail: string | null
  repo: string | null
  url: string | null
  session_id: string | null
  session_name: string | null
  task_id: string | null
  task_name: string | null
}

export interface ReceiptCursor {
  at: string
  id: string
}

const DEFAULT_AUDIT_RETENTION_DAYS = 365
const MIN_AUDIT_RETENTION_DAYS = 90

/**
 * How many days of the audit trail the hub keeps and serves (GOV-02, `REMO_AUDIT_RETENTION_DAYS`,
 * default 365, floor 90). It only bounds what the feed and the export reach: nothing is ever deleted
 * on the strength of it.
 */
export function auditRetentionDays(): number {
  const n = Number(process.env.REMO_AUDIT_RETENTION_DAYS)
  return Number.isFinite(n) && n > 0 ? Math.max(Math.floor(n), MIN_AUDIT_RETENTION_DAYS) : DEFAULT_AUDIT_RETENTION_DAYS
}

/** Largest window a request may name; a longer one than the retention is cut to the retention. */
export const RECEIPTS_MAX_DAYS = 3650
const DETAIL_MAX = 500

/** All of one user's receipts in the window, unsorted. Columns: rid, kind, at, subject, status, detail, repo, url, session_id, task_id. */
function feed(userId: string, days: number) {
  const since = sql`now() - make_interval(days => ${days})`
  return sql`
    SELECT 'ledger:' || l.id AS rid,
           CASE WHEN l.kind = 'inject' THEN 'turn' ELSE 'limit' END AS kind,
           l.created_at AS at,
           CASE WHEN l.kind = 'inject' THEN split_part(l.counter_key, ':', 1) ELSE 'lifetime' END AS subject,
           CASE l.kind
             WHEN 'inject' THEN CASE WHEN l.released_at IS NULL THEN 'allowed' ELSE 'not_sent' END
             WHEN 'reset' THEN 'reset'
             ELSE split_part(l.token, ':', 2)
           END AS status,
           NULL::text AS detail,
           CASE WHEN l.counter_key LIKE 'heal:%' THEN substr(l.counter_key, length('heal:' || l.user_id || ':') + 1) END AS repo,
           NULL::text AS url,
           l.session_id,
           CASE WHEN l.counter_key LIKE 'task:%' THEN substr(l.counter_key, 6) END AS task_id
      FROM automation_inject_ledger l
     WHERE l.user_id = ${userId} AND l.created_at >= ${since}
    UNION ALL
    SELECT 'run:' || r.id, 'auto_dev', r.created_at, r.command, r.outcome, r.decision_rationale,
           r.repo_key, r.pr_url, r.session_id, NULL::text
      FROM routine_run_log r
      JOIN sessions s ON s.id = r.session_id AND s.user_id = ${userId}::uuid
     WHERE r.created_at >= ${since}
       -- a counted turn already has its ledger receipt
       AND NOT EXISTS (
         SELECT 1 FROM automation_inject_ledger l
          WHERE l.session_id = r.session_id AND l.token = r.inject_token AND l.kind = 'inject'
       )
    UNION ALL
    SELECT 'heal:' || h.id, 'heal', h.created_at, h.source, COALESCE(h.outcome, 'in_progress'), NULL::text,
           h.repo_ident, NULL::text, h.session_id, NULL::text
      FROM heal_events h
     WHERE h.user_id = ${userId}::uuid AND h.created_at >= ${since}
    UNION ALL
    SELECT 'work:' || w.id, 'site_work', w.created_at, w.site_key,
           -- a finished run is 'completed' whatever happened to the site: deploy_status is the hub's own observation
           CASE WHEN w.status = 'completed'
                THEN COALESCE(w.deploy_status, CASE WHEN w.published THEN 'published' ELSE 'not_published' END)
                ELSE w.status END,
           COALESCE(w.reason, w.summary), -- the hub's reason for a failure wins over the agent's own account
           w.repo_ident, COALESCE(w.live_url, w.pr_url), w.session_id, NULL::text
      FROM work_runs w
     WHERE w.user_id = ${userId} AND w.created_at >= ${since}
    UNION ALL
    SELECT 'check:' || q.id, 'task_check', q.created_at, q.detector, q.disposition, q.fix_kind,
           NULL::text, NULL::text, NULL::text, q.task_id
      FROM task_qc_findings q
     WHERE q.user_id = ${userId}::uuid AND q.created_at >= ${since}
    UNION ALL
    SELECT 'cap:' || c.id, 'limit', c.created_at, c.cap, c.disposition, NULL::text,
           NULL::text, NULL::text, c.session_id, c.task_id
      FROM cap_hit_events c
     WHERE c.user_id = ${userId}::uuid AND c.created_at >= ${since}
    UNION ALL
    SELECT 'alarm:' || a.id, 'limit', a.created_at, 'daily_token_alarm', a.pct || '%', NULL::text,
           NULL::text, NULL::text, NULL::text, NULL::text
      FROM token_cap_alarms a
     WHERE a.user_id = ${userId} AND a.created_at >= ${since}
    UNION ALL
    SELECT 'switch:' || k.id || ':' || e.status, 'switch', e.at, k.scope, e.status,
           CASE WHEN k.scope <> 'global' AND e.status = 'stopped' THEN k.reason END,
           NULL::text, NULL::text, k.session_id, NULL::text
      FROM automation_kill_switch k
      CROSS JOIN LATERAL (VALUES ('stopped', k.engaged_at), ('resumed', k.released_at)) AS e(status, at)
     WHERE (k.scope = 'global' OR k.user_id = ${userId}) AND e.at >= ${since}
    UNION ALL
    SELECT 'stoprun:' || x.id, 'switch', x.stopped_at, 'run', 'run_stopped', NULL::text,
           NULL::text, NULL::text, x.session_id, x.task_id
      FROM automation_stopped_runs x
     WHERE x.user_id = ${userId} AND x.stopped_at >= ${since}
  `
}

export async function listReceipts(args: {
  userId: string
  kinds?: readonly ReceiptKind[]
  days: number
  before?: ReceiptCursor
  limit: number
}): Promise<Receipt[]> {
  const kinds = [...(args.kinds?.length ? args.kinds : RECEIPT_KINDS)]
  const before = args.before
    ? sql`AND (f.at, f.rid) < (${args.before.at}::text::timestamptz, ${args.before.id}::text)`
    : sql``
  return await sql<Receipt[]>`
    SELECT p.rid AS id, p.kind,
           to_char(p.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
           left(p.subject, ${DETAIL_MAX}) AS subject,
           left(p.status, ${DETAIL_MAX}) AS status,
           left(p.detail, ${DETAIL_MAX}) AS detail,
           p.repo,
           -- these links can come from agent output: only http(s) ever leaves the hub
           CASE WHEN p.url ~* '^https?://' THEN p.url END AS url,
           s.id AS session_id, s.name AS session_name,
           t.id AS task_id, t.name AS task_name
      FROM (
        SELECT * FROM (${feed(args.userId, args.days)}) f
         WHERE f.kind = ANY(${kinds}::text[]) ${before}
         ORDER BY f.at DESC, f.rid DESC
         LIMIT ${args.limit}
      ) p
      LEFT JOIN sessions s ON s.id = p.session_id AND s.user_id = ${args.userId}::uuid
      LEFT JOIN scheduled_tasks t ON t.id = p.task_id AND t.user_id = ${args.userId}::uuid
     ORDER BY p.at DESC, p.rid DESC
  `
}

/** Receipts per kind in the window, for the filter. Kinds with none are present as 0. */
export async function countReceipts(args: { userId: string; days: number }): Promise<Record<ReceiptKind, number>> {
  const rows = await sql<{ kind: ReceiptKind; n: number }[]>`
    SELECT f.kind, COUNT(*)::int AS n FROM (${feed(args.userId, args.days)}) f GROUP BY f.kind
  `
  const out = Object.fromEntries(RECEIPT_KINDS.map((k) => [k, 0])) as Record<ReceiptKind, number>
  for (const r of rows) out[r.kind] = r.n
  return out
}
