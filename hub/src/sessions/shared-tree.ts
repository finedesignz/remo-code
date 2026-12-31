/**
 * MSESS-08: several sessions on one working tree (docs/github-session-keying.md).
 *
 * Git gives no safety between agents writing in one checkout, so an additional
 * session on an occupied directory must be acknowledged when it is created
 * (RISK-01), is flagged in every session list (RISK-02), and is never a target for
 * automation, nor is any session it shares the directory with (RISK-03).
 *
 * Only additional sessions (`session_handle` set) create sharing. Two primary rows
 * that spell one directory differently predate handles and keep their behaviour.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { sql } from '../db/postgres.ts'
import { normPath } from '../db/session-caps-dal.ts'
import { hashToken } from '../lib/crypto.ts'
import type { DispatchGate } from '../dispatch/pipeline.ts'

export const SHARED_TREE_GATE_NAME = 'shared_tree'

export interface TreeSession {
  id: string
  project_dir: string | null
  hostname: string | null
  session_handle: string | null
  /** The CLI runs, or is starting. */
  live: boolean
}

/** Same directory on the same machine. An unknown host counts as the same one. */
function sameTree(a: Pick<TreeSession, 'project_dir' | 'hostname'>, b: Pick<TreeSession, 'project_dir' | 'hostname'>): boolean {
  if (!a.project_dir || !b.project_dir || normPath(a.project_dir) !== normPath(b.project_dir)) return false
  return !a.hostname || !b.hostname || a.hostname.toLowerCase() === b.hostname.toLowerCase()
}

/** How many OTHER live sessions work in this session's directory. */
export function countTreeSharers(target: TreeSession, sessions: TreeSession[]): number {
  return sessions.filter(
    (s) => s.id !== target.id && s.live && (s.session_handle !== null || target.session_handle !== null) && sameTree(s, target),
  ).length
}

type TreeRow = TreeSession & { acknowledged: boolean; repo_key: string | null }

/**
 * Additional sessions, live sessions, and the target. Cloud and orchestrator rows have no repo checkout.
 * The host is where the session runs now: `sessions.hostname` keeps the first host it ever had.
 */
async function loadTreeRows(userId: string, targetId: string | null, ignoreRunId: string | null = null): Promise<TreeRow[]> {
  const rows = await sql<TreeRow[]>`
    SELECT id, project_dir, session_handle, repo_key, live,
           COALESCE((
             SELECT sup.hostname FROM session_runs r JOIN supervisors sup ON sup.id = r.supervisor_id
             WHERE r.session_id = t.id AND r.ended_at IS NULL AND r.id IS DISTINCT FROM ${ignoreRunId}
             ORDER BY r.started_at DESC LIMIT 1
           ), hostname) AS hostname,
           COALESCE(concurrent_writes_acknowledged, false) AS acknowledged
    FROM (
      SELECT s.*, (s.status = 'online'
               -- A turn that never finished leaves 'thinking' behind for good; the caps age it the same way.
               OR (s.status = 'thinking' AND COALESCE(s.last_activity, s.created_at) > now() - interval '2 hours') OR EXISTS (
               SELECT 1 FROM session_runs r
               WHERE r.session_id = s.id AND r.ended_at IS NULL AND r.id IS DISTINCT FROM ${ignoreRunId})) AS live
      FROM sessions s
      WHERE s.user_id = ${userId} AND s.deleted_at IS NULL AND s.is_rootless = false
        AND s.is_orchestrator = false AND s.cloud_session_id IS NULL
    ) t
    WHERE live OR session_handle IS NOT NULL OR id::text = ${targetId}
  `
  return [...rows]
}

type TreeCheck = { ok: true } | { ok: false; reason: 'shared_tree' | 'shared_tree_check_failed' }

async function failClosed(check: () => Promise<boolean>): Promise<TreeCheck> {
  try {
    return (await check()) ? { ok: false, reason: 'shared_tree' } : { ok: true }
  } catch (err) {
    console.error(`[shared-tree] check failed, refusing automation: ${(err as Error)?.message ?? err}`)
    return { ok: false, reason: 'shared_tree_check_failed' }
  }
}

/**
 * May automation use this session? A session created as a sharer is refused even while alone.
 * `launchHost` is the machine a launch is about to use, which may not be the one it ran on before.
 */
export function checkSessionTree(userId: string, sessionId: string, launchHost?: string): Promise<TreeCheck> {
  return failClosed(async () => {
    const rows = await loadTreeRows(userId, sessionId)
    const row = rows.find((r) => r.id === sessionId)
    if (!row) return false
    const target = launchHost ? { ...row, hostname: launchHost } : row
    return target.acknowledged || countTreeSharers(target, rows) > 0
  })
}

/**
 * May automation start the primary session of this directory? For starts that name no session.
 * A `github://owner/repo` identifier names no directory, so any live additional session of that
 * repo refuses it.
 */
export function checkDirectoryTree(userId: string, repo: string): Promise<TreeCheck> {
  return failClosed(async () => {
    const rows = await loadTreeRows(userId, null)
    return rows.some((r) => r.live && r.session_handle !== null && (
      (!!r.project_dir && normPath(r.project_dir) === normPath(repo)) || r.repo_key?.toLowerCase() === repo.toLowerCase()
    ))
  })
}

/**
 * Does any live or starting session work in this directory on this machine? `ignoreRunId` is the caller's own run
 * row, when it reserved one before asking.
 */
export async function isDirectoryLive(
  userId: string, projectDir: string, hostname: string | null, ignoreRunId: string | null = null,
): Promise<boolean> {
  const rows = await loadTreeRows(userId, null, ignoreRunId)
  return rows.some((r) => r.live && sameTree(r, { project_dir: projectDir, hostname }))
}

/** RISK-03. Required on every machine gate list (hub/test/shared-tree-coverage.test.ts). */
export const sharedTreeGate: DispatchGate = {
  name: SHARED_TREE_GATE_NAME,
  check: (req) => checkSessionTree(req.userId, req.sessionId),
}

export type CreateAdditionalSessionResult =
  | { ok: true; sessionId: string; sessionHandle: string; name: string; projectDir: string; sharesTree: boolean }
  | { ok: false; reason: 'session_not_found' | 'no_project_dir' }
  | { ok: false; reason: 'shared_tree_ack_required'; projectDir: string; occupants: number }

/** `<repo> #2`, `<repo> #3`, ...: one above the highest number in use for this repo or directory. */
function nextSessionName(
  base: { project_dir: string | null; repo_key: string | null; github_repo: string | null; tree_base_dir: string | null },
  rows: { name: string; project_dir: string | null; repo_key: string | null; tree_base_dir: string | null }[],
): string {
  const label = (base.github_repo ?? (base.tree_base_dir ?? base.project_dir)?.split(/[\\/]/).filter(Boolean).pop() ?? 'session').slice(0, 90)
  const used = rows
    .filter((r) => base.repo_key
      ? r.repo_key === base.repo_key
      : (r.tree_base_dir ?? r.project_dir) === (base.tree_base_dir ?? base.project_dir))
    .filter((r) => r.name.startsWith(`${label} #`))
    .map((r) => Number(r.name.slice(label.length + 2)))
    .filter(Number.isInteger)
  return `${label} #${Math.max(1, ...used) + 1}`
}

/**
 * Create an additional session next to `baseSessionId`: in the same directory, or in
 * `projectDir` (another worktree of the repo). An occupied directory is refused unless
 * the caller passes the user's explicit acknowledgement, which is stored on the row.
 * `hostname` is the machine it will run on, when that is not the base session's.
 * `worktreeBranch` marks `projectDir` as a worktree the hub made, which it may later remove.
 * Does not check the live-session caps; the caller does.
 */
export async function createAdditionalSession(input: {
  userId: string
  baseSessionId: string
  name?: string
  projectDir?: string
  hostname?: string
  worktreeBranch?: string
  acknowledgeSharedTree?: boolean
}): Promise<CreateAdditionalSessionResult> {
  const { userId, baseSessionId } = input
  // Replaced when the agent connects; until then no token matches it.
  const tokenHash = await hashToken(randomBytes(32).toString('hex'))
  return sql.begin(async (tx): Promise<CreateAdditionalSessionResult> => {
    // Two parallel creates on one free directory must not both see it as free.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'additional-session:' + userId})::bigint)`
    const rows = await tx<(Omit<TreeSession, 'live'> & {
      live_hostname: string | null; name: string; repo_key: string | null; github_owner: string | null; github_repo: string | null; cli_kind: string
      tree_base_dir: string | null; dangerously_skip_permissions: boolean | null
    })[]>`
      SELECT id, name, project_dir, hostname, session_handle, repo_key, github_owner, github_repo, cli_kind,
             tree_base_dir, dangerously_skip_permissions,
             (SELECT sup.hostname FROM session_runs r JOIN supervisors sup ON sup.id = r.supervisor_id
              WHERE r.session_id = sessions.id AND r.ended_at IS NULL
              ORDER BY r.started_at DESC LIMIT 1) AS live_hostname
      FROM sessions
      WHERE user_id = ${userId} AND deleted_at IS NULL AND is_rootless = false
        AND is_orchestrator = false AND cloud_session_id IS NULL
    `
    const base = rows.find((r) => r.id === baseSessionId)
    if (!base) return { ok: false, reason: 'session_not_found' }
    const projectDir = input.projectDir ?? base.project_dir
    if (!projectDir) return { ok: false, reason: 'no_project_dir' }
    const hostname = input.hostname ?? base.hostname

    // A row occupies the machine it is recorded on and the one it runs on now, which can differ.
    const tree = { project_dir: projectDir, hostname }
    const occupants = rows.filter((r) => sameTree(r, tree)
      || (r.live_hostname !== null && sameTree({ project_dir: r.project_dir, hostname: r.live_hostname }, tree))).length
    if (occupants > 0 && input.acknowledgeSharedTree !== true) {
      return { ok: false, reason: 'shared_tree_ack_required', projectDir, occupants }
    }
    const sessionHandle = randomUUID()
    const name = input.name ?? nextSessionName(base, rows)
    const inserted = await tx<{ id: string }[]>`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, cli_kind, hostname, repo_key,
                            github_owner, github_repo, session_handle, concurrent_writes_acknowledged,
                            hub_worktree_branch, tree_base_dir, dangerously_skip_permissions)
      VALUES (${userId}, ${name}, ${projectDir}, ${tokenHash}, ${base.cli_kind}, ${hostname}, ${base.repo_key},
              ${base.github_owner}, ${base.github_repo}, ${sessionHandle}, ${occupants > 0},
              ${input.worktreeBranch ?? null}, ${base.tree_base_dir ?? base.project_dir},
              -- Never looser than the session it was started from; the column would default to TRUE.
              ${base.dangerously_skip_permissions})
      RETURNING id
    `
    return { ok: true, sessionId: inserted[0]!.id, sessionHandle, name, projectDir, sharesTree: occupants > 0 }
  }) as Promise<CreateAdditionalSessionResult>
}
