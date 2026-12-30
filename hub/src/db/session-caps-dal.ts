/**
 * MSESS-05 - live-session caps per (user, repo) and per user (CAP-01, CAP-02).
 *
 * These sit on top of the per-supervisor concurrency budget: the budget bounds one
 * host, these bound one repo and one account across every host. They are enforced
 * inside `reserveSessionSlot`, the one seam every ordinary session start goes
 * through, under that function's per-user advisory lock, so parallel starts on
 * different hosts cannot both take the last slot.
 *
 * WHAT COUNTS AS LIVE. One unit per session, host and directory, from three sources:
 *   - an open `session_runs` row on a supervisor seen in the last
 *     LIVE_SUPERVISOR_WINDOW. Rows left open by a hub crash on a host that never came
 *     back would otherwise hold a slot forever (the `at_capacity` lockout class);
 *   - a session the hub marks connected although it has no open run. A supervisor
 *     socket drop closes every run while the CLIs keep running, so counting runs
 *     alone would read zero after each hub deploy;
 *   - a CLI a connected supervisor lists in its `session_inventory`.
 * `online` is reset at hub boot but `thinking` is not, so a `thinking` row only
 * counts while it is recent. The orchestrator (a singleton with its own unique
 * index and launcher) and cloud sessions (no local CLI) are never counted.
 *
 * The CLI a start replaces (same session, directory and, when known, host) does not
 * count against it: restarting one of N live sessions adds nothing.
 */
import path from 'node:path'
import { sql } from './postgres.ts'
import { buildRepoKey, canonicalGithubRepoIdent, repoKeyFromGitRepository } from '../lib/repo-key.ts'

export const DEFAULT_SESSION_CAP_PER_REPO = 4
export const DEFAULT_SESSION_CAP_PER_USER = 24

const LIVE_SUPERVISOR_WINDOW = '10 minutes'
const THINKING_WINDOW = '2 hours'

/** A bad value falls back to the default. There is no value that means "no cap". */
function capFromEnv(name: string, fallback: number): number {
  const n = Number(process.env[name]?.trim() || NaN)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback
}

export function sessionCapPerRepo(): number {
  return capFromEnv('REMO_SESSION_CAP_PER_REPO', DEFAULT_SESSION_CAP_PER_REPO)
}

export function sessionCapPerUser(): number {
  return capFromEnv('REMO_SESSION_CAP_PER_USER', DEFAULT_SESSION_CAP_PER_USER)
}

/**
 * Canonical form of a path for equality. Resolves `.`/`..`/repeated separators.
 * Windows-style paths (drive letter or backslashes) are case-folded; POSIX
 * paths stay case-SENSITIVE (`/srv/Code` != `/srv/code`).
 */
export function normPath(p: string): string {
  if (!p) return ''
  if (/^[a-zA-Z]:/.test(p) || p.includes('\\') || p.startsWith('//')) {
    return path.win32.normalize(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  }
  return path.posix.normalize(p).replace(/(.)\/+$/, '$1')
}

export interface CapTarget {
  /** The session being started, when the caller knows it. */
  sessionId: string | null
  /** Working directory of the start. The external heal route passes a repo slug here. */
  repoPath: string | null
  /** The start makes an additional session, so nothing live is exempt as "itself". */
  additional?: boolean
  /** Host the start is for. Only a CLI on that host can be the one it replaces. */
  supervisorId?: string | null
}

export type SessionCapDecision =
  /** `sessionId` is the session this start belongs to, or null when none exists yet. */
  | { ok: true; sessionId: string | null }
  | { ok: false; scope: 'repo' | 'user'; running: number; cap: number }

interface SessionRow {
  id: string
  project_dir: string | null
  repo_key: string | null
  is_rootless: boolean
  is_orchestrator: boolean
  /** NULL on the directory's primary session, set on every extra one (MSESS-01). */
  session_handle: string | null
  /** The folder an additional session was started from (MSESS-07). */
  tree_base_dir?: string | null
  connected: boolean
}

interface OpenRunRow {
  session_id: string | null
  repo_path: string
  supervisor_id?: string | null
  /** From a host's `session_inventory` rather than a run row. */
  reported?: boolean
}

interface LiveEntry {
  sessionId: string | null
  /** Supervisor the CLI runs on; '' when only the session's own status says it is live. */
  host: string
  paths: Set<string>
  repoKey: string | null
  /** Folder shared by a repo's worktrees when it has no repo key. */
  baseDir?: string
}

/** Normalized local path -> `github://owner/repo`, from the supervisor's repo inventory. */
export type RepoKeyByPath = ReadonlyMap<string, string>

async function inventoryRepoKeys(userId: string, supervisorId?: string): Promise<RepoKeyByPath> {
  // Loaded on use: a static import would tie every module that only reserves a slot to
  // the WebSocket layer.
  const registry = await import('../ws/supervisor-registry.ts')
  const keys = new Map<string, string>()
  // Every host's scan: the last one to report must not erase another host's worktrees.
  const repos = registry.getUserRepoEntries?.(userId, supervisorId) ?? registry.getUserInventory(userId)?.repos ?? []
  for (const r of repos) {
    if (r.git_origin_github) keys.set(normPath(r.local_path), buildRepoKey(r.git_origin_github))
  }
  return keys
}

/**
 * Repo key of a start that has no session row. The inventory knows every worktree on
 * disk; the external heal route passes an ident, a remote URL or an `owner/repo` slug.
 */
function repoKeyFromPath(p: string | null, inventory: RepoKeyByPath): string | null {
  if (!p) return null
  const known = inventory.get(normPath(p))
  if (known) return known
  if ( /^[a-zA-Z]:/.test(p) || p.includes('\\')) return null
  return canonicalGithubRepoIdent(p) ?? repoKeyFromGitRepository(p)
}

/**
 * Repo key of a session. A row created without git info has none stored, so the
 * inventory decides, or its worktrees would each get the repo's whole cap.
 */
function sessionRepoKey(s: SessionRow, inventory: RepoKeyByPath): string | null {
  return s.repo_key?.toLowerCase() ?? inventory.get(normPath(s.project_dir ?? '')) ?? null
}

/**
 * One entry per live CLI: per session, host and directory, since worktrees started without a
 * handle all connect to their repo's primary session. Exported for unit tests.
 */
export function collectLiveSessions(
  sessions: SessionRow[],
  runs: OpenRunRow[],
  inventory: RepoKeyByPath = new Map(),
): LiveEntry[] {
  const byId = new Map(sessions.map((s) => [s.id, s]))
  const live = new Map<string, LiveEntry>()
  const backed = new Set<string>()
  const entryFor = (s: SessionRow, dir: string, host = ''): LiveEntry => {
    const key = `${s.id}\n${host}\n${dir}`
    let e = live.get(key)
    if (!e) {
      e = { sessionId: s.id, host, paths: new Set(dir ? [dir] : []), repoKey: sessionRepoKey(s, inventory) }
      live.set(key, e)
    }
    if (s.tree_base_dir) e.baseDir = normPath(s.tree_base_dir)
    return e
  }

  const unbound: LiveEntry[] = []
  for (const r of runs) {
    const s = r.session_id ? byId.get(r.session_id) : undefined
    if (s?.is_orchestrator) continue
    const p = normPath(r.repo_path)
    if (s) {
      const before = live.size
      entryFor(s, p, r.supervisor_id ?? '')
      backed.add(s.id)
      // A primary CLI only the host reports may be the one an unbound run started: count it once.
      // A handled start's run carries its session from the outset, so it is never unbound.
      // Run rows come first in `runs`, so every unbound one is already collected.
      if (r.reported && live.size > before && s.session_handle === null) {
        const i = unbound.findIndex((u) => u.host === r.supervisor_id && u.paths.has(p))
        if (i >= 0) unbound.splice(i, 1)
      }
    }
    // No session row: not connected yet, or the row was deleted under a live run.
    else unbound.push({ sessionId: null, host: r.supervisor_id ?? '', paths: new Set([p]), repoKey: repoKeyFromPath(r.repo_path, inventory) })
  }

  for (const s of sessions) {
    if (!s.connected || s.is_orchestrator || backed.has(s.id)) continue
    const e = entryFor(s, s.project_dir ? normPath(s.project_dir) : '')
    // The run that started this session may still be unbound: same CLI, count it once.
    const i = unbound.findIndex((u) => [...u.paths].some((p) => e.paths.has(p)))
    if (i >= 0) unbound.splice(i, 1)
  }
  return [...live.values(), ...unbound]
}

/** Pure cap decision. Exported for unit tests. */
export function decideSessionCaps(
  target: CapTarget,
  sessions: SessionRow[],
  runs: OpenRunRow[],
  caps: { perRepo: number; perUser: number },
  inventory: RepoKeyByPath = new Map(),
): SessionCapDecision {
  const targetPath = target.repoPath ? normPath(target.repoPath) : ''
  // A start that names only a path belongs to that directory's primary session, the
  // one an agent without a session handle binds to.
  const row = target.sessionId
    ? sessions.find((s) => s.id === target.sessionId)
    : targetPath
      ? sessions.find(
          (s) =>
            s.session_handle === null &&
            !s.is_orchestrator &&
            !s.is_rootless &&
            !!s.project_dir &&
            normPath(s.project_dir) === targetPath,
        )
      : undefined
  const sessionId = target.additional ? null : (target.sessionId ?? row?.id ?? null)

  const units = collectLiveSessions(sessions, runs, inventory)
  const primaries = new Set(sessions.filter((s) => s.session_handle === null).map((s) => s.id))
  const onlyUnit = units.filter((u) => u.sessionId === sessionId).length === 1
  // An `owner/repo` slug or a remote URL (external heal) names no directory to compare.
  const isDir = /^([a-z]:|\/)/i.test(targetPath)
  /** The CLI this start replaces, which therefore does not count against it. */
  const replaced = (e: LiveEntry): boolean => {
    if (target.additional || e.sessionId === null) return false
    if (target.supervisorId && e.host && e.host !== target.supervisorId) return false
    const inTargetDir = !!targetPath && e.paths.has(targetPath)
    if (sessionId !== null) {
      // Another directory is another CLI, even when it is the session's only one.
      return e.sessionId === sessionId && (!targetPath || inTargetDir || (!isDir && onlyUnit))
    }
    // A worktree folder with no row of its own runs under its repo's primary session.
    return !target.sessionId && inTargetDir && primaries.has(e.sessionId)
  }
  const others = units.filter((e) => !replaced(e))

  // What the target host's scan says is at this path beats the key stored on the row.
  const repoKey = inventory.get(targetPath) ?? (row && sessionRepoKey(row, inventory)) ?? repoKeyFromPath(target.repoPath, inventory)
  if (repoKey || targetPath) {
    // Worktrees of a repo with no repo key are tied together by the folder they were started from.
    const baseDir = row?.tree_base_dir ? normPath(row.tree_base_dir) : targetPath
    const sameRepo = others.filter(
      (e) => (!!repoKey && e.repoKey === repoKey) || (!!targetPath && e.paths.has(targetPath))
        || (!!baseDir && (e.paths.has(baseDir) || e.baseDir === baseDir)),
    ).length
    if (sameRepo >= caps.perRepo) return { ok: false, scope: 'repo', running: sameRepo, cap: caps.perRepo }
  }
  if (others.length >= caps.perUser) {
    return { ok: false, scope: 'user', running: others.length, cap: caps.perUser }
  }
  return { ok: true, sessionId }
}

/**
 * Load the user's live set and decide. Pass the reservation's transaction as `db`
 * so the decision and the run INSERT share one locked window.
 */
export async function checkSessionCaps(
  userId: string,
  target: CapTarget,
  db: typeof sql = sql,
): Promise<SessionCapDecision> {
  const sessions = await db<SessionRow[]>`
    SELECT id, project_dir, repo_key, is_rootless, is_orchestrator, session_handle, tree_base_dir,
           (status = 'online'
             OR (status = 'thinking' AND last_activity > now() - ${THINKING_WINDOW}::interval)) AS connected
    FROM sessions
    WHERE user_id = ${userId} AND deleted_at IS NULL AND cloud_session_id IS NULL
  `
  const runs = await db<OpenRunRow[]>`
    SELECT r.session_id, r.repo_path, r.supervisor_id
    FROM session_runs r
    JOIN supervisors s ON s.id = r.supervisor_id
    WHERE r.user_id = ${userId} AND r.ended_at IS NULL
      AND s.last_seen_at > now() - ${LIVE_SUPERVISOR_WINDOW}::interval
  `
  // Run rows do not survive a socket drop or a replay the host refuses as a duplicate,
  // so what each host says is running counts too. Same session, host and directory = one.
  const registry = await import('../ws/supervisor-registry.ts')
  const known = new Set(sessions.map((s) => s.id))
  const running = (registry.getUserRunningClis?.(userId) ?? []).filter((c) => known.has(c.session_id))
  return decideSessionCaps(target, [...sessions], [...runs, ...running.map((c) => ({ ...c, reported: true }))], {
    perRepo: sessionCapPerRepo(),
    perUser: sessionCapPerUser(),
  }, await inventoryRepoKeys(userId, target.supervisorId ?? undefined))
}

/**
 * Give an open run its session once the CLI has connected (CAP-03). Needed only for
 * the first start on a path the hub had no session for, and only for a directory's
 * primary session: an extra session's run carries its id from the start. Does nothing
 * when several unbound runs match, and never moves a run that already has a session.
 */
export async function bindOpenRunToSession(
  userId: string,
  sessionId: string,
  projectDir: string,
): Promise<string | null> {
  const open = await sql<{ id: string; repo_path: string }[]>`
    SELECT id, repo_path FROM session_runs
    WHERE user_id = ${userId} AND session_id IS NULL AND ended_at IS NULL
  `
  const target = normPath(projectDir)
  const matches = open.filter((r) => normPath(r.repo_path) === target)
  if (matches.length !== 1) return null
  const bound = await sql<{ id: string }[]>`
    UPDATE session_runs SET session_id = ${sessionId}
    WHERE id = ${matches[0]!.id} AND session_id IS NULL AND ended_at IS NULL
      AND EXISTS (SELECT 1 FROM sessions WHERE id = ${sessionId} AND user_id = ${userId})
    RETURNING id
  `
  return bound[0]?.id ?? null
}
