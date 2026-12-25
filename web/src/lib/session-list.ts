/**
 * Shared session-list selector — the SINGLE source of truth for how the repo /
 * session list is derived across every surface (sidebar, grid Default tab,
 * settings Connections, session pickers/dropdowns).
 *
 * Two regressions this fixes, in one place so they can't drift per-surface:
 *
 *  1. Worktree collapse. remo-code only ever connects to the MAIN clone of a
 *     GitHub repo, never its git worktrees. `GET /api/sessions` returns one row
 *     per `repo_key` but ALSO carries every known `local_paths[]` (incl.
 *     worktrees) purely to feed the Launch path-picker. Surfaces must therefore
 *     key/dedupe by `repo_key` and never render a suffixed worktree dir
 *     (`…/<repo>-<slug>`) as its own entry. Sessions with a null `repo_key`
 *     (legacy/local-only) fall back to keying by session id.
 *
 *  2. Connected-first ordering. Online (online/thinking, or the supervisor
 *     `active` flag) sessions sort above offline ones, with a stable secondary
 *     sort by display label.
 *
 *  3. Several sessions per repo (MSESS). A row with a `session_handle` is an
 *     additional session the user created, never a duplicate: it is not collapsed.
 *
 * Mirrors the hub's canonical-path intent in
 * `hub/src/ws/supervisor-registry.ts` (prefer `canonical && !is_worktree`,
 * never a worktree dir).
 */
import type { CodeSession } from '../hooks/useSessions'

/** A session is "connected"/online when the supervisor hosts it. */
export function isSessionOnline(s: Pick<CodeSession, 'status' | 'active'>): boolean {
  return s.status === 'online' || s.status === 'thinking' || s.active === true
}

/** True when a path looks like a git worktree dir (`…/<repo>-<slug>`), never the clone. */
function pathIsWorktree(s: CodeSession): boolean {
  if (!s.project_dir) return false
  const lp = (s.local_paths ?? []).find((p) => p.local_path === s.project_dir)
  if (lp) return lp.is_worktree && !lp.canonical
  return false
}

/** Prefer the session whose cwd is the canonical (non-worktree) checkout. */
function preferCanonical(a: CodeSession, b: CodeSession): CodeSession {
  const aw = pathIsWorktree(a)
  const bw = pathIsWorktree(b)
  if (aw !== bw) return aw ? b : a
  // Both same worktree-ness → keep the most-recently-active.
  const at = a.last_activity ? Date.parse(a.last_activity) : 0
  const bt = b.last_activity ? Date.parse(b.last_activity) : 0
  return bt > at ? b : a
}

/**
 * Collapse worktree/duplicate rows: one entry per `repo_key`, preferring the
 * canonical (non-worktree) session. Sessions with no `repo_key`, and additional
 * sessions (`session_handle` set), are kept as-is, keyed by id. Order of first appearance is otherwise preserved.
 */
export function collapseWorktrees(sessions: CodeSession[]): CodeSession[] {
  const list = Array.isArray(sessions) ? sessions : []
  const byKey = new Map<string, CodeSession>()
  const order: string[] = []
  for (const s of list) {
    const key = s.repo_key && !s.session_handle ? `repo:${s.repo_key}` : `id:${s.id}`
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, s)
      order.push(key)
    } else {
      byKey.set(key, preferCanonical(prev, s))
    }
  }
  return order.map((k) => byKey.get(k)!)
}

/**
 * Connections-list worktree filter (settings repo table). The legacy `repo.scan`
 * shape carries no introspection, so the hub enriches each scanned repo from the
 * supervisor's `repo_inventory` with `is_worktree` / `is_canonical`. A repo is
 * HIDDEN when it is a worktree OR an explicitly-non-canonical sibling clone; the
 * canonical clone (and any entry missing the flags — legacy/unenriched scan)
 * stays visible. Single source of truth so SupervisorPage + tests can't drift.
 */
export function isWorktreeOrNonCanonicalRepo(
  l: { is_worktree?: boolean; is_canonical?: boolean },
): boolean {
  return l.is_worktree === true || l.is_canonical === false
}

/** Display label for sort/title — owner/repo when GitHub-keyed, else folder/name. */
export function sessionDisplayLabel(s: CodeSession): string {
  if (s.github_owner && s.github_repo) return `${s.github_owner}/${s.github_repo}`
  if (s.project_dir) {
    const folder = s.project_dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
    if (folder) return folder
  }
  return s.name
}

/** The name identifies this session: the user renamed it, or it is an additional session. */
export function hasOwnName(s: CodeSession): boolean {
  return !!s.name && (s.name_is_custom === true || !!s.session_handle)
}

/** Title where the repo is not already shown: the session's own name, else owner/repo or folder. */
export function sessionTitle(s: CodeSession): string {
  return hasOwnName(s) ? s.name : sessionDisplayLabel(s)
}

/** Title under a repo heading: the session's own name, else the repo's short name. */
export function siblingLabel(s: CodeSession): string {
  if (hasOwnName(s)) return s.name
  return s.github_repo || sessionDisplayLabel(s)
}

/** Primary session first, then by name with numbers in order (`app #2` before `app #10`). */
function compareSiblings(a: CodeSession, b: CodeSession): number {
  if (!a.session_handle !== !b.session_handle) return a.session_handle ? 1 : -1
  return siblingLabel(a).localeCompare(siblingLabel(b), undefined, { numeric: true })
}

/** Orchestrator, ambient and cloud sessions do not belong to a repo checkout. */
function isRepoSession(s: CodeSession): boolean {
  return !s.is_orchestrator && !s.is_rootless && !s.cloud_session_id
}

export interface RepoNest {
  key: string
  /** Heading for the nested sessions; null for a session shown on its own. */
  label: string | null
  sessions: CodeSession[]
}

/**
 * Nest the sessions of one repo under a single heading. A repo with one session stays
 * an ordinary row. Order of first appearance is kept.
 */
export function nestByRepo(sessions: CodeSession[]): RepoNest[] {
  const byRepo = new Map<string, CodeSession[]>()
  for (const s of sessions) {
    const ident = isRepoSession(s) ? sessionRepoIdent(s) : null
    const key = ident ?? `id:${s.id}`
    const siblings = byRepo.get(key)
    if (siblings) siblings.push(s)
    else byRepo.set(key, [s])
  }
  return Array.from(byRepo, ([key, list]) => (list.length === 1
    ? { key: list[0].id, label: null, sessions: list }
    : { key, label: sessionDisplayLabel(list.find((s) => !s.session_handle) ?? list[0]), sessions: [...list].sort(compareSiblings) }))
}

/** Same folder, ignoring separator style and, for Windows paths only, case. */
function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (p: string | null | undefined) => {
    const s = (p ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
    return /^([a-z]:|\/\/)/i.test(s) ? s.toLowerCase() : s
  }
  return !!a && !!b && norm(a) === norm(b)
}

type RepoRef = { ident: string | null; path: string | null; hostname: string | null }

/** Every session of one repo on one machine. */
function sessionsOfRepo(sessions: CodeSession[], repo: RepoRef): CodeSession[] {
  const here = sessions.filter((s) => isRepoSession(s)
    && (!s.hostname || !repo.hostname || s.hostname.toLowerCase() === repo.hostname.toLowerCase()))
  // A folder whose GitHub repo the hub cannot see is matched by path; its worktrees by that session's repo,
  // or by the folder they were made from when there is no repo to name.
  const inFolder = (s: CodeSession) => samePath(s.project_dir, repo.path) || samePath(s.tree_base_dir, repo.path)
  const repoKeys = new Set([repo.ident, ...here.filter(inFolder).map((s) => s.repo_key)])
  return here.filter((s) => inFolder(s) || (!!s.repo_key && repoKeys.has(s.repo_key)))
}

/**
 * The session another one is created from: the repo's primary on this machine, if it has one.
 * The hub creates the new session in the base session's folder, so a session that lives in one of
 * `otherClones` (another listed clone on this machine) is never used for this folder.
 */
export function repoBaseSession(sessions: CodeSession[], repo: RepoRef, otherClones: string[] = []): CodeSession | null {
  const own = sessionsOfRepo(sessions, repo).filter((s) => !s.session_handle)
  return own.find((s) => samePath(s.project_dir, repo.path))
    ?? own.find((s) => !otherClones.some((p) => !samePath(p, repo.path) && samePath(s.project_dir, p)))
    ?? null
}

/** Whether a git remote URL points at exactly this GitHub `owner/repo`. */
export function remoteIsRepo(remote: string | null | undefined, fullName: string): boolean {
  const path = (remote ?? '').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()
  const want = fullName.toLowerCase()
  return path.endsWith(`/${want}`) || path.endsWith(`:${want}`)
}

/**
 * The sessions to nest under a repo row of the Connections table: every session of that
 * repo on this machine, or none while the repo only has its primary session.
 */
export function repoRowSessions(
  sessions: CodeSession[],
  repo: RepoRef,
): CodeSession[] {
  const own = sessionsOfRepo(sessions, repo)
  return own.some((s) => s.session_handle) ? collapseWorktrees(own).sort(compareSiblings) : []
}

/**
 * Repo ident for a session, for grouping. GitHub-keyed → `repo_key` (already
 * "github://owner/repo"); else the canonical local path → `path://<path>`; else
 * null (ungroupable → Ungrouped section). Mirrors web/src/lib/repo-ident.
 */
export function sessionRepoIdent(s: CodeSession): string | null {
  if (s.repo_key) return s.repo_key
  // Prefer the canonical (non-worktree) local path; fall back to project_dir.
  const canonical = (s.local_paths ?? []).find((p) => p.canonical && !p.is_worktree)
  const path = canonical?.local_path ?? s.project_dir
  if (path) return `path://${path}`
  return null
}

/** Online (connected) sessions first, then offline; stable secondary sort by label. */
export function sortConnectedFirst(sessions: CodeSession[]): CodeSession[] {
  return [...(Array.isArray(sessions) ? sessions : [])].sort((a, b) => {
    const ao = isSessionOnline(a) ? 0 : 1
    const bo = isSessionOnline(b) ? 0 : 1
    if (ao !== bo) return ao - bo
    return sessionDisplayLabel(a).localeCompare(sessionDisplayLabel(b)) || compareSiblings(a, b)
  })
}

/**
 * The canonical derived repo/session list every surface should render:
 * worktrees collapsed by repo_key, then connected-first + label-sorted, then
 * the orchestrator session (if any) pinned to the very top.
 */
export function repoSessionList(sessions: CodeSession[]): CodeSession[] {
  const collapsed = collapseWorktrees(sessions)
  const sorted = sortConnectedFirst(collapsed)
  const orchIdx = sorted.findIndex((s) => s.is_orchestrator)
  if (orchIdx <= 0) return sorted
  const orch = sorted[orchIdx]
  return [orch, ...sorted.filter((_, i) => i !== orchIdx)]
}

/**
 * The shared-tree count for each directory on one machine. A row in Connections stands for the
 * directory's primary session, so that session's count wins; without one, the highest is used.
 */
export function treeSharersByPath(
  sessions: Pick<CodeSession, 'project_dir' | 'hostname' | 'session_handle' | 'shares_tree_with'>[],
  hostname: string | undefined,
): Map<string, number> {
  const primary = new Map<string, number>()
  const highest = new Map<string, number>()
  for (const s of sessions) {
    if (!s.project_dir) continue
    if (hostname && s.hostname && s.hostname.toLowerCase() !== hostname.toLowerCase()) continue
    const count = s.shares_tree_with ?? 0
    if (!s.session_handle) primary.set(s.project_dir, Math.max(count, primary.get(s.project_dir) ?? 0))
    highest.set(s.project_dir, Math.max(count, highest.get(s.project_dir) ?? 0))
  }
  return new Map([...highest, ...primary])
}
