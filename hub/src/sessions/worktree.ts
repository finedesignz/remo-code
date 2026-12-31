/**
 * MSESS-07: a person starts another session on a repo, by default in a git worktree of its
 * own (docs/github-session-keying.md "Worktrees").
 *
 * The supervisor does the git work (supervisor/src/commands/session-worktree.ts): it derives
 * the path, marks what it made, and refuses to remove anything else. The hub decides who may
 * ask, records which session a worktree was made for, and never sends a path to create.
 */
import { createHash } from 'node:crypto'
import { sql } from '../db/postgres.ts'
import { checkSessionCaps, normPath } from '../db/session-caps-dal.ts'
import { sameDir } from '../db/session-handle-dal.ts'
import { parseSnippet, runSupervisorReadCommand } from '../ext/supervisor-read.ts'
import { pickSupervisorForSession, pickTargetSupervisor } from '../telegram/launch.ts'
import { getChannel, broadcastToUser } from '../ws/registry.ts'
import {
  findSupervisorForSession, getSupervisor, getUserRunningClis, sendRequest, supportsSessionHandle,
} from '../ws/supervisor-registry.ts'
import { listSessionsForUserEnriched } from './enrich.ts'
import { createAdditionalSession, isDirectoryLive } from './shared-tree.ts'

/** Longer than everything one supervisor command may take, so a reply is never abandoned mid-work. */
const WORKTREE_TIMEOUT_MS = 600_000

type Status = 200 | 201 | 400 | 404 | 409 | 429 | 502 | 504
export interface RouteResult { status: Status; body: Record<string, unknown> }
type Refusal = { ok: false } & RouteResult

const refuse = (status: Status, error: string, extra: Record<string, unknown> = {}): Refusal =>
  ({ ok: false, status, body: { error, ...extra } })

/** The supervisor's error codes a person can act on. Anything else is a failure on its side. */
function commandRefusal(error: string | undefined): Refusal {
  switch (error) {
    case 'unknown_command': return refuse(409, 'supervisor_update_required')
    case 'supervisor_offline': return refuse(409, 'supervisor_offline')
    case 'supervisor_timeout': return refuse(504, 'supervisor_timeout')
    case 'invalid_branch':
    case 'invalid_args': return refuse(400, 'invalid_branch')
    case 'not_a_git_repo':
    case 'bare_repo':
    case 'repo_has_no_commits':
    case 'path_outside_roots':
    case 'worktree_outside_roots':
    case 'worktree_path_exists':
    case 'branch_checked_out':
    case 'worktree_dirty':
    case 'worktree_unreferenced_commits':
    case 'worktree_has_submodules':
    case 'not_a_session_worktree': return refuse(409, error)
    default: return refuse(502, 'worktree_failed', { detail: error ?? 'no_reply' })
  }
}

type Host = { ok: true; supervisorId: string; hostname: string } | Refusal

/**
 * `requested` (the machine the person is adding the session on) when given, and nothing else.
 * Otherwise where the session runs now, else the machine it is recorded on.
 */
async function hostOf(userId: string, session: { id: string; hostname: string | null }, requested?: string): Promise<Host> {
  if (requested) {
    const target = await pickTargetSupervisor(userId, requested)
    return target.ok ? target : refuse(409, 'supervisor_offline')
  }
  const live = findSupervisorForSession(session.id, userId)
  const entry = live ? getSupervisor(live.supervisorId) : null
  if (live && entry) return { ok: true, supervisorId: live.supervisorId, hostname: entry.hostname }
  const pick = await pickSupervisorForSession(userId, session)
  if (pick.ok) return pick
  return refuse(409, pick.reason === 'supervisor_ambiguous' ? 'supervisor_ambiguous' : 'supervisor_offline')
}

/** WT-03: is `branch` what this directory has checked out? Not knowing counts as a refusal. */
async function requireBranch(supervisorId: string, projectDir: string, branch: string): Promise<{ ok: true } | Refusal> {
  let current: string | null = null
  try {
    const res: any = await sendRequest(supervisorId, { type: 'repo.list_branches', repo_path: projectDir } as any, 15_000)
    if (res?.ok) current = res.data?.current ?? null
  } catch {}
  if (!current) return refuse(502, 'branch_check_failed')
  if (current === branch) return { ok: true }
  return refuse(409, 'branch_conflict', {
    current_branch: current,
    requested_branch: branch,
    offer: 'worktree',
    detail: `This directory is on ${current}. Start the session in a new worktree to work on ${branch}.`,
  })
}

/**
 * The base session's directory may be another machine's, and a supervisor starts nothing outside its roots. Only the
 * machine can say: it resolves links before it compares, so the hub's copy of the paths cannot decide this.
 */
async function requireFolder(supervisorId: string, dir: string): Promise<{ ok: true } | Refusal> {
  let res: any
  try {
    // Behind the gate this lists branches, which is up to three git commands of 10s each.
    res = await sendRequest(supervisorId, { type: 'repo.list_branches', repo_path: dir } as any, 40_000)
  } catch {
    return refuse(504, 'supervisor_timeout')
  }
  // Only a success accepts the folder: the gate itself can fail in other ways. A folder without git succeeds.
  if (res?.ok) return { ok: true }
  if (res?.error === 'sandbox_escape') return refuse(409, 'path_outside_roots')
  if (res?.error === 'sandbox_check_timeout') return refuse(504, 'supervisor_timeout')
  return refuse(502, 'folder_check_failed', { detail: res?.error ?? 'no_reply' })
}

/** WT-03 for a start that carries a branch: refused when it would move HEAD under a live session. */
export async function checkBranchSwitch(input: {
  userId: string; supervisorId: string; hostname: string | null; projectDir: string; branch: string
  /** The run row this same start already holds, which is not a live session. */
  ownRunId?: string
}): Promise<{ ok: true } | Refusal> {
  if (!(await isDirectoryLive(input.userId, input.projectDir, input.hostname, input.ownRunId ?? null))) return { ok: true }
  return requireBranch(input.supervisorId, input.projectDir, input.branch)
}

/**
 * The same name until a session is actually recorded for it: if the supervisor's reply is lost, the retry finds and
 * reuses the worktree it made, where a random name would orphan it. Soft-deleted rows count, so a name is not reused.
 */
async function defaultBranch(userId: string, baseDir: string): Promise<string> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM sessions
    WHERE user_id = ${userId} AND COALESCE(tree_base_dir, project_dir) = ${baseDir}
  `
  return `session/${createHash('sha256').update(`${userId}\0${baseDir}\0${row!.n}`).digest('hex').slice(0, 8)}`
}

export async function createRepoSession(input: {
  userId: string
  baseSessionId: string
  mode: 'worktree' | 'same_dir'
  branch?: string
  name?: string
  acknowledgeSharedTree: boolean
  /** The machine whose page the person used. One repo on two hosts shares a base session. */
  supervisorId?: string
}): Promise<RouteResult> {
  const { userId, baseSessionId, name } = input
  const base = (await sql<{ id: string; project_dir: string | null; hostname: string | null; repo_key: string | null; tree_base_dir: string | null }[]>`
    SELECT id, project_dir, hostname, repo_key, tree_base_dir FROM sessions
    WHERE id = ${baseSessionId} AND user_id = ${userId} AND deleted_at IS NULL AND is_rootless = false
      AND is_orchestrator = false AND cloud_session_id IS NULL
  `)[0]
  if (!base) return refuse(404, 'session_not_found')
  if (!base.project_dir) return refuse(409, 'no_project_dir')

  const host = await hostOf(userId, base, input.supervisorId)
  if (!host.ok) return host
  // It could be created, but this supervisor would start the directory's primary session instead.
  if (!supportsSessionHandle(host.supervisorId)) return refuse(409, 'supervisor_update_required')

  // MSESS-05. The binding check is the locked one in reserveSessionSlot; this one keeps a
  // session that could not start from leaving a worktree behind.
  const caps = await checkSessionCaps(userId, { sessionId: null, repoPath: base.repo_key ?? base.tree_base_dir ?? base.project_dir, additional: true })
  if (!caps.ok) return refuse(429, 'at_capacity', { scope: caps.scope, running: caps.running, cap: caps.cap })

  let worktree: { path: string; branch: string; reused: boolean } | null = null
  if (input.mode === 'worktree') {
    const branch = input.branch ?? await defaultBranch(userId, base.tree_base_dir ?? base.project_dir)
    const r = await runSupervisorReadCommand(
      host.supervisorId, userId, 'session.worktree_ensure', [base.project_dir, branch], WORKTREE_TIMEOUT_MS,
    )
    worktree = parseSnippet<{ path: string; branch: string; reused: boolean }>(r)
    if (!worktree?.path) return commandRefusal(r.error)
  } else if (input.supervisorId) {
    const check = await requireFolder(host.supervisorId, base.project_dir)
    if (!check.ok) return check
  }
  if (input.mode === 'same_dir' && input.branch) {
    const check = await requireBranch(host.supervisorId, base.project_dir, input.branch)
    if (!check.ok) return check
  }

  const removeUnused = async () => {
    // A reused worktree may hold someone's work, and may belong to another session.
    if (!worktree || worktree.reused) return
    const r = await runSupervisorReadCommand(
      host.supervisorId, userId, 'session.worktree_remove', [worktree.path, ''], WORKTREE_TIMEOUT_MS,
    )
    if (r.exit_code !== 0) console.error(`[worktree] left behind on ${host.hostname}: ${worktree.path} (${r.error})`)
  }
  let created: Awaited<ReturnType<typeof createAdditionalSession>>
  try {
    created = await createAdditionalSession({
      userId, baseSessionId, name, hostname: host.hostname,
      ...(worktree
        ? { projectDir: worktree.path, worktreeBranch: worktree.branch }
        : { acknowledgeSharedTree: input.acknowledgeSharedTree }),
    })
  } catch (err) {
    await removeUnused()
    throw err
  }
  if (!created.ok) {
    if (created.reason !== 'shared_tree_ack_required') {
      await removeUnused()
      return refuse(created.reason === 'session_not_found' ? 404 : 409, created.reason)
    }
    // Another session took this worktree, so it stays.
    if (worktree) return refuse(409, 'branch_checked_out')
    return refuse(409, created.reason, { project_dir: created.projectDir, occupants: created.occupants, offer: 'worktree' })
  }
  try {
    broadcastToUser(userId, { type: 'session_list', sessions: await listSessionsForUserEnriched(userId) } as any)
  } catch (err) {
    console.error(`[worktree] session_list broadcast failed: ${(err as Error)?.message ?? err}`)
  }
  return {
    status: 201,
    body: {
      session_id: created.sessionId,
      name: created.name,
      project_dir: created.projectDir,
      hostname: host.hostname,
      shares_tree: created.sharesTree,
      hub_worktree: worktree ? { path: worktree.path, branch: worktree.branch } : null,
    },
  }
}

/** The worktree the hub made for this session, or null when its directory is the user's own. */
export async function getHubWorktree(userId: string, sessionId: string): Promise<{ path: string; branch: string } | null> {
  const row = (await sql<{ path: string; branch: string }[]>`
    SELECT project_dir AS path, hub_worktree_branch AS branch FROM sessions
    WHERE id = ${sessionId} AND user_id = ${userId} AND hub_worktree_branch IS NOT NULL AND project_dir IS NOT NULL
  `)[0]
  return row ? { path: row.path, branch: row.branch } : null
}

/** Is a run open, or a CLI reported, at or under this directory on this machine? */
async function runsInside(userId: string, hostname: string, dir: string): Promise<boolean> {
  const root = normPath(dir)
  const inside = (p: string) => normPath(p) === root || normPath(p).startsWith(`${root}/`)
  const sameHost = (h: string | undefined) => h?.toLowerCase() === hostname.toLowerCase()
  const runs = await sql<{ repo_path: string; hostname: string }[]>`
    SELECT r.repo_path, s.hostname FROM session_runs r JOIN supervisors s ON s.id = r.supervisor_id
    WHERE r.user_id = ${userId} AND r.ended_at IS NULL
  `
  return runs.some((r) => sameHost(r.hostname) && inside(r.repo_path))
    || getUserRunningClis(userId).some((c) => sameHost(getSupervisor(c.supervisor_id)?.hostname) && inside(c.repo_path))
}

/** WT-04: remove the worktree of a session that has been deleted. */
export async function removeSessionWorktree(input: { userId: string; sessionId: string; force: boolean }): Promise<RouteResult> {
  const { userId, sessionId, force } = input
  const row = (await sql<{ id: string; path: string; hostname: string | null; deleted: boolean }[]>`
    SELECT id, project_dir AS path, hostname, deleted_at IS NOT NULL AS deleted FROM sessions
    WHERE id = ${sessionId} AND user_id = ${userId} AND hub_worktree_branch IS NOT NULL AND project_dir IS NOT NULL
  `)[0]
  if (!row) return refuse(404, 'no_hub_worktree')
  if (!row.deleted) return refuse(409, 'session_not_deleted')
  // Deleting closes the run rows at once, but the CLI takes a few seconds to exit.
  if (getChannel(sessionId) || findSupervisorForSession(sessionId, userId)) return refuse(409, 'session_still_running')
  const others = await sql<{ project_dir: string }[]>`
    SELECT project_dir FROM sessions WHERE user_id = ${userId} AND deleted_at IS NULL AND project_dir IS NOT NULL
  `
  if (others.some((o) => sameDir(o.project_dir, row.path))) return refuse(409, 'worktree_in_use')

  const host = await hostOf(userId, row)
  if (!host.ok) return host
  // A folder started by path runs under the repo's primary session, so no session row names this directory.
  if (await runsInside(userId, host.hostname, row.path)) return refuse(409, 'worktree_in_use')
  const r = await runSupervisorReadCommand(
    host.supervisorId, userId, 'session.worktree_remove', [row.path, force ? 'force' : ''], WORKTREE_TIMEOUT_MS,
  )
  const out = parseSnippet<{ removed: boolean; branch: string | null }>(r)
  if (!out) return commandRefusal(r.error)
  await sql`UPDATE sessions SET hub_worktree_branch = NULL WHERE id = ${sessionId} AND user_id = ${userId}`
  return { status: 200, body: { removed: out.removed, kept_branch: out.branch } }
}
