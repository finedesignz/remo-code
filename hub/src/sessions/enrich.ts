/**
 * Shared session enrichment — the SINGLE source of truth for the derived
 * fields the web expects on a session row.
 *
 * `active` and `local_paths` are NOT columns on `sessions`; they are derived
 * from the supervisor registry at read time. The raw DAL `listSessions()`
 * therefore cannot return them.
 *
 * Every surface that hands session rows to the web MUST enrich them here.
 * `useSessions` (web) REPLACES its entire list on each WS `session_list`
 * message, so an unenriched broadcast silently strips `active` off rows the
 * REST call had just populated — which empties the grid's virtual Default tab
 * (membership = `sessions.filter(s => s.active)`) while List View, keyed on
 * `status`, keeps working. Keep the WS payload and the REST payload identical.
 */
import { listSessions } from '../db/dal'
import { countTreeSharers, type TreeSession } from './shared-tree.ts'
import { getActiveSessionIdsForUser, getKnownLocalPathsForRepoKey } from '../ws/supervisor-registry.ts'

type EnrichInput = {
  id: string
  status: string
  repo_key?: string | null
  cloud_session_id?: string | null
  project_dir?: string | null
  hostname?: string | null
  session_handle?: string | null
  is_rootless?: boolean
  is_orchestrator?: boolean
}

/**
 * Add the derived `active` + `local_paths` + `shares_tree_with` fields to raw `listSessions()` rows.
 *
 * `active` is authoritative from the supervisor's `session_inventory` push (the
 * supervisor is currently hosting a runner for this session_id), falling back
 * to the DB status column for pre-0.5.7 supervisors that push no inventory.
 *
 * `shares_tree_with` (MSESS-08) counts the other live sessions in the same working tree.
 */
export function enrichSessionsForUser<T extends EnrichInput>(
  userId: string,
  rows: T[],
) {
  const activeIds = getActiveSessionIdsForUser(userId)
  const isLive = (s: T) => activeIds.has(s.id) || s.status === 'online' || s.status === 'thinking'
  const trees = new Map(rows
    .filter((s) => !s.cloud_session_id && !s.is_rootless && !s.is_orchestrator)
    .map((s): [string, TreeSession] => [s.id, {
      id: s.id,
      project_dir: s.project_dir ?? null,
      hostname: s.hostname ?? null,
      session_handle: s.session_handle ?? null,
      live: isLive(s),
    }]))
  const all = [...trees.values()]
  // Without an additional session nothing can share, which is the common case.
  const mayShare = all.some((t) => t.session_handle !== null)
  return rows.map((s) => {
    const tree = mayShare ? trees.get(s.id) : undefined
    return {
      ...s,
      // Cloud sessions have no supervisor-hosted runner; they stay reachable
      // (sends relay via any online supervisor), so they're always listed.
      active: isLive(s) || !!s.cloud_session_id,
      local_paths: s.repo_key ? getKnownLocalPathsForRepoKey(userId, s.repo_key) : [],
      shares_tree_with: tree ? countTreeSharers(tree, all) : 0,
    }
  })
}

/** `listSessions` + enrichment — the exact shape `GET /api/sessions` and every
 *  WS `session_list` broadcast must send. */
export async function listSessionsForUserEnriched(userId: string) {
  return enrichSessionsForUser(userId, (await listSessions(userId)) as any[])
}
