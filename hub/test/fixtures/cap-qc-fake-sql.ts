/**
 * PTYCAP-09 in-memory fake of the postgres.js tag for src/cap-qc/dal.ts statements.
 * `begin` SERIALIZES transactions (emulating the per-user advisory lock) and yields to the
 * event loop between statements so a missing lock would interleave and fail the tests.
 * Control-flow proof only: the real lock + PK semantics are proven on postgres in e2e (Task 11).
 */
export interface FakeState {
  claims: Array<{ user_id: string; cap: string; task_key: string; window_bucket: string; event_id: string; created_at: Date }>
  ledger: any[]
  escalations: Map<string, Date>
  statements: string[]
  tasks: Array<{ id: string; user_id: string; task_type: string; enabled?: boolean }>
  users: Array<{ id: string; email: string | null; timezone: string }>
  beginCalls: number
  failOn: RegExp | null
  delivered: string[][]
  /** task ids with a non-terminal run */
  openRuns: string[]
  /** clock used for claim created_at */
  now: number
}

export function createCapQcFakeSql() {
  const state: FakeState = {
    claims: [],
    ledger: [],
    escalations: new Map(),
    statements: [],
    tasks: [],
    users: [],
    beginCalls: 0,
    failOn: null,
    delivered: [],
    openRuns: [],
    now: Date.now(),
  }
  const text = (s: TemplateStringsArray) => s.join('?').replace(/\s+/g, ' ').trim()

  const run = async (s: TemplateStringsArray, v: any[]): Promise<any[]> => {
    const t = text(s)
    state.statements.push(t)
    await Promise.resolve()
    if (state.failOn && state.failOn.test(t)) throw new Error('fake_sql_failure')
    if (t.startsWith('SELECT pg_advisory_xact_lock')) return []
    if (t.startsWith('SELECT floor(extract(epoch FROM clock_timestamp())')) {
      return [{ bucket: String(Math.floor(state.now / Number(v[0]))) }]
    }
    if (t.startsWith('SELECT 1 AS one FROM cap_qc_claims')) {
      const [u, cap, tk, wb] = v
      return state.claims.some((c) => c.user_id === u && c.cap === cap && c.task_key === tk && c.window_bucket === wb) ? [{ one: 1 }] : []
    }
    if (t.startsWith('SELECT COUNT(*)::int AS n FROM cap_qc_claims')) {
      const [u] = v // cutoff is the DB clock (state.now) - 24h, never an app-supplied parameter
      const cutoff = state.now - 86_400_000
      return [{ n: state.claims.filter((c) => c.user_id === u && c.created_at.getTime() >= cutoff).length }]
    }
    if (t.startsWith('INSERT INTO cap_qc_claims')) {
      const [u, cap, tk, wb, ev] = v
      if (state.claims.some((c) => c.user_id === u && c.cap === cap && c.task_key === tk && c.window_bucket === wb)) return []
      state.claims.push({ user_id: u, cap, task_key: tk, window_bucket: wb, event_id: ev, created_at: new Date(state.now) })
      return [{ event_id: ev }]
    }
    if (t.startsWith('INSERT INTO cap_hit_events')) {
      const [id, user_id, cap, origin, task_id, session_id, top_spender_task_id, share_pct, window_bucket, disposition] = v
      state.ledger.push({ id, user_id, cap, origin, task_id, session_id, top_spender_task_id, share_pct, window_bucket, disposition, qc_run_id: null })
      return []
    }
    if (t.startsWith('UPDATE cap_hit_events SET qc_run_id')) {
      const [run, id, u] = v
      const r = state.ledger.find((x) => x.id === id && x.user_id === u)
      if (r) r.qc_run_id = run
      return []
    }
    if (t.startsWith('UPDATE cap_hit_events SET disposition')) {
      const [d, id, u] = v
      const r = state.ledger.find((x) => x.id === id && x.user_id === u)
      if (r) r.disposition = d
      return []
    }
    if (t.startsWith("SELECT id FROM scheduled_tasks WHERE user_id = ? AND task_type = 'task_qc' AND enabled = true")) {
      const r = state.tasks.find((x) => x.user_id === v[0] && x.task_type === 'task_qc' && x.enabled !== false)
      return r ? [{ id: r.id }] : []
    }
    if (t.startsWith('SELECT email, timezone FROM users')) {
      const r = state.users.find((x) => x.id === v[0])
      return r ? [{ email: r.email, timezone: r.timezone }] : []
    }
    if (t.startsWith('INSERT INTO cap_qc_escalations')) {
      const [u, cap, now, , cutoff] = v
      const key = `${u}|${cap}`
      const last = state.escalations.get(key)
      if (last === undefined || last < cutoff) {
        state.escalations.set(key, now)
        return [{ user_id: u }]
      }
      return []
    }
    if (t.startsWith('UPDATE cap_qc_escalations SET last_sent_at = to_timestamp(0)')) {
      const key = `${v[0]}|${v[1]}`
      const cur = state.escalations.get(key)
      if (cur !== undefined && cur.getTime() === (v[2] as Date).getTime()) state.escalations.set(key, new Date(0))
      return []
    }
    if (t.startsWith('SELECT id FROM scheduled_task_runs WHERE task_id')) {
      return state.openRuns.includes(String(v[0])) ? [{ id: 'open-run' }] : []
    }
    if (t.startsWith('UPDATE task_qc_findings SET digest_sent_at')) {
      state.delivered.push(v[1])
      return []
    }
    throw new Error(`cap-qc fake sql: unrecognised statement: ${t}`)
  }

  let chain: Promise<unknown> = Promise.resolve()
  const sql: any = (s: TemplateStringsArray, ...v: any[]) => run(s, v)
  sql.unsafe = async () => []
  sql.begin = (cb: (tx: any) => Promise<any>) => {
    state.beginCalls++
    const next = chain.then(() => cb(sql))
    chain = next.catch(() => undefined)
    return next
  }
  return { sql, state }
}
