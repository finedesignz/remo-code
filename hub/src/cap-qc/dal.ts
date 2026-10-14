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
