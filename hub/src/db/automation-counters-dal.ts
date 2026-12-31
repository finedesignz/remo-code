// hub/src/db/automation-counters-dal.ts
// Read side of the lifetime inject ledger for Settings > Usage (GET /api/automation/lifetime).
//
// Which keys are listed: those the caller has at least one ledger row for, the same ownership rule
// resetLifetimeCounter applies. What `used` counts: exactly what the lifetime gate counts
// (dispatch/automation-controls.ts countLifetime: unreleased 'inject' rows since the key's latest
// 'reset' marker, over the whole key). hub/test/e2e/automation-counters.e2e.test.ts holds the two equal.
// Names come only from rows the caller owns.

import { sql } from './postgres'
import { adoptLegacyTriageRows } from '../dispatch/automation-controls'

export const LIFETIME_COUNTER_LIST_LIMIT = 100

export type CounterKind = 'task' | 'session' | 'heal' | 'triage' | 'task_qc' | 'corch' | 'other'

export interface LifetimeCounterRow {
  counter_key: string
  kind: CounterKind
  /** Task, session, repository or work item. null when there is nothing readable to show. */
  name: string | null
  used: number
  last_inject_at: string
}

export interface LifetimeCounterList {
  counters: LifetimeCounterRow[]
  /** Keys with a non-zero count, including those past the list limit. */
  total: number
}

const KINDS: Record<string, CounterKind> = {
  task: 'task',
  session: 'session',
  heal: 'heal',
  triage: 'triage',
  taskqc: 'task_qc',
  corch: 'corch',
}

/** `<family>:<rest>`; heal and triage keys carry the user id first, and a repo ident has its own colons. */
export function parseCounterKey(userId: string, key: string): { kind: CounterKind; ref: string } {
  const at = key.indexOf(':')
  const kind = at > 0 ? (KINDS[key.slice(0, at)] ?? 'other') : 'other'
  let ref = at > 0 ? key.slice(at + 1) : key
  if ((kind === 'heal' || kind === 'triage') && ref.startsWith(`${userId}:`)) ref = ref.slice(userId.length + 1)
  return { kind, ref }
}

async function namesFor(userId: string, parsed: Array<{ kind: CounterKind; ref: string }>): Promise<Map<string, string>> {
  const refs = (kind: CounterKind) => parsed.filter((p) => p.kind === kind).map((p) => p.ref)
  const out = new Map<string, string>()
  const add = (kind: CounterKind, rows: Array<{ id: string; name: string | null }>) => {
    for (const r of rows) if (r.name) out.set(`${kind}:${r.id}`, r.name)
  }
  const tasks = refs('task')
  if (tasks.length > 0) {
    add('task', await sql<{ id: string; name: string | null }[]>`
      SELECT id::text AS id, name FROM scheduled_tasks
      WHERE id::text = ANY(${tasks}::text[]) AND user_id::text = ${userId}
    `)
  }
  const sessions = refs('session')
  if (sessions.length > 0) {
    add('session', await sql<{ id: string; name: string | null }[]>`
      SELECT id::text AS id, name FROM sessions
      WHERE id::text = ANY(${sessions}::text[]) AND user_id::text = ${userId}
    `)
  }
  const items = refs('corch')
  if (items.length > 0) {
    add('corch', await sql<{ id: string; name: string | null }[]>`
      SELECT id::text AS id, title AS name FROM corch_work_items
      WHERE id::text = ANY(${items}::text[]) AND user_id::text = ${userId}
    `)
  }
  return out
}

/** Highest counts first, so a spent or nearly spent key is never below the list limit. */
export async function listLifetimeCounters(userId: string): Promise<LifetimeCounterList> {
  await adoptLegacyTriageRows(userId)
  const rows = await sql<{ counter_key: string; used: number; last_inject_at: Date; total: number }[]>`
    WITH mine AS (
      SELECT DISTINCT counter_key FROM automation_inject_ledger WHERE user_id = ${userId}
    ), resets AS (
      SELECT counter_key, MAX(seq) AS seq FROM automation_inject_ledger
      WHERE kind = 'reset' AND counter_key IN (SELECT counter_key FROM mine)
      GROUP BY counter_key
    )
    SELECT l.counter_key,
           COUNT(*)::int AS used,
           MAX(l.created_at) AS last_inject_at,
           (COUNT(*) OVER ())::int AS total
    FROM automation_inject_ledger l
    JOIN mine m ON m.counter_key = l.counter_key
    LEFT JOIN resets r ON r.counter_key = l.counter_key
    WHERE l.kind = 'inject' AND l.released_at IS NULL AND l.seq > COALESCE(r.seq, 0)
    GROUP BY l.counter_key
    ORDER BY used DESC, last_inject_at DESC
    LIMIT ${LIFETIME_COUNTER_LIST_LIMIT}
  `
  const parsed = rows.map((r) => parseCounterKey(userId, r.counter_key))
  // Names are cosmetic: a failed lookup must not hide a spent counter.
  const names = await namesFor(userId, parsed).catch((err: any) => {
    console.warn(`[automation-counters] name lookup failed: ${err?.message ?? err}`)
    return new Map<string, string>()
  })
  return {
    counters: rows.map((r, i) => {
      const { kind, ref } = parsed[i]!
      return {
        counter_key: r.counter_key,
        kind,
        name: kind === 'heal' ? ref : (names.get(`${kind}:${ref}`) ?? null),
        used: Number(r.used),
        last_inject_at: new Date(r.last_inject_at).toISOString(),
      }
    }),
    total: Number(rows[0]?.total ?? 0),
  }
}
