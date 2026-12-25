/**
 * MSESS-07 (WT-01, WT-04): git worktrees for additional sessions of a repo. Hub-driven over the
 * allowlisted `run_command` RPC; deliberately not advertised, so no scheduled task can reach them.
 *
 *   session.worktree_ensure  [dir, branch]             -> {path, branch, start_point, reused}
 *   session.worktree_remove  [path, "force" | ""]      -> {removed, branch}
 *
 * Invariants:
 *  - The path is derived here, never taken from the hub: a sibling of the repo's main working tree,
 *    `<repo>-<branch slug>`, inside the configured roots.
 *  - `worktree_ensure` never touches HEAD of an existing working tree.
 *  - Every worktree made here carries a marker in its git admin directory. `worktree_remove` refuses a
 *    directory without it, so a directory the user created is never deleted, whatever the hub says.
 *  - Removal keeps the branch, and without "force" it refuses to discard uncommitted work.
 *  - Errors are codes. Git output is never echoed back.
 */
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { sanitizeSpawnEnv } from '../runners/env-sanitize'
import { assertTargetWithinRoots, assertWithinRoots } from '../sandbox'
import type { CommandResult } from './index'

const MARKER = 'remo-session-worktree'
const GIT_TIMEOUT_MS = 60_000
/** Ignored directories that hold nothing a person wrote: removal may discard them without `force`. */
const DISPOSABLE = new Set(['node_modules', 'dist', 'build', 'out', 'target', '.next', '.turbo', '.cache', 'coverage', '.remo'])
/** Git may be configured to hide untracked files, which `worktree remove` would then delete as clean. */
const SHOW_UNTRACKED = ['-c', 'status.showUntrackedFiles=normal']
/** A checkout of a large repo, or its deletion. Still below the hub's RPC timeout. */
const GIT_TREE_TIMEOUT_MS = 240_000

let rootsImpl: () => string[] = () => {
  // Lazy: loading the config must not happen at import time (tests, bundle order).
  const { loadConfig } = require('../config') as typeof import('../config')
  return loadConfig().roots ?? []
}

/** Test seam. */
export function __setSessionWorktreeRootsForTest(roots: () => string[]): void {
  rootsImpl = roots
}

const fail = (error: string): CommandResult => ({ exit_code: 1, error })
const done = (data: object): CommandResult => ({ exit_code: 0, snippet: JSON.stringify(data) })

interface GitResult { ok: boolean; out: string }

async function git(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<GitResult> {
  const p = Bun.spawn(['git', ...args], {
    cwd,
    // Nobody can answer a credential prompt here.
    env: { ...sanitizeSpawnEnv({ ...process.env }, { scrubDeployCredentials: true }), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    stdout: 'pipe',
    stderr: 'ignore',
    windowsHide: true,
  })
  const timer = setTimeout(() => { try { p.kill() } catch {} }, timeoutMs)
  try {
    const out = await new Response(p.stdout).text()
    return { ok: (await p.exited) === 0, out: out.trim() }
  } finally {
    clearTimeout(timer)
  }
}

interface Worktree { path: string; branch: string | null; bare: boolean }

/** `git worktree list`; the main working tree is always first. */
async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const r = await git(cwd, ['worktree', 'list', '--porcelain'])
  if (!r.ok) return []
  return r.out.split(/\r?\n\r?\n/).filter(Boolean).map((block) => {
    const lines = block.split(/\r?\n/)
    const value = (key: string) => lines.find((l) => l.startsWith(`${key} `))?.slice(key.length + 1) ?? null
    return {
      path: resolve(value('worktree') ?? ''),
      branch: value('branch')?.replace(/^refs\/heads\//, '') ?? null,
      bare: lines.includes('bare'),
    }
  })
}

function samePath(a: string, b: string): boolean {
  const [x, y] = [resolve(a), resolve(b)]
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

async function markerPath(worktree: string): Promise<string | null> {
  const r = await git(worktree, ['rev-parse', '--path-format=absolute', '--git-dir'])
  return r.ok ? join(r.out, MARKER) : null
}

const refExists = async (cwd: string, ref: string) => (await git(cwd, ['rev-parse', '--verify', '--quiet', ref])).ok

/** The remote's default branch as last fetched, or HEAD for a repo without a remote. */
async function startPoint(cwd: string): Promise<string> {
  const head = await git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  if (head.ok && head.out && await refExists(cwd, `refs/remotes/${head.out}`)) return head.out
  for (const ref of ['origin/main', 'origin/master']) {
    if (await refExists(cwd, `refs/remotes/${ref}`)) return ref
  }
  return 'HEAD'
}

export function worktreeSlug(branch: string): string {
  return branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '')
}

let queue: Promise<unknown> = Promise.resolve()

/** One command at a time: two for the same branch must see each other's result, not a half-made worktree. */
function serialized(work: () => Promise<CommandResult>): Promise<CommandResult> {
  const run = queue.then(work)
  queue = run.catch(() => {})
  return run
}

export const runSessionWorktreeEnsure = (args: string[]) => serialized(() => ensure(args))
export const runSessionWorktreeRemove = (args: string[]) => serialized(() => remove(args))

async function ensure(args: string[]): Promise<CommandResult> {
  const [dir, branch] = args
  if (!dir || !branch || branch.startsWith('-') || branch.length > 200) return fail('invalid_args')
  const roots = rootsImpl()
  let cwd: string
  try {
    cwd = (await assertWithinRoots(dir, roots)).realRepo
  } catch {
    return fail('path_outside_roots')
  }
  if (!(await git(cwd, ['check-ref-format', `refs/heads/${branch}`])).ok) return fail('invalid_branch')
  const slug = worktreeSlug(branch)
  if (!slug) return fail('invalid_branch')

  const worktrees = await listWorktrees(cwd)
  const main = worktrees[0]
  if (!main) return fail('not_a_git_repo')
  if (main.bare) return fail('bare_repo')
  const path = join(dirname(main.path), `${basename(main.path)}-${slug}`)
  try {
    await assertTargetWithinRoots(path, roots)
  } catch {
    return fail('worktree_outside_roots')
  }

  // An earlier call whose reply was lost, or a worktree kept when its session was removed.
  const existing = worktrees.find((w) => samePath(w.path, path))
  if (existing && existsSync(path)) {
    const marker = await markerPath(path)
    if (existing.branch === branch && marker && existsSync(marker)) {
      return done({ path, branch, start_point: null, reused: true })
    }
    return fail('worktree_path_exists')
  }
  if (existsSync(path)) return fail('worktree_path_exists')
  if (worktrees.some((w) => w.branch === branch)) return fail('branch_checked_out')

  // Best effort: offline, the last fetched state is still a valid start.
  await git(cwd, ['fetch', '--quiet', 'origin'])
  let start = branch
  let add: string[]
  if (await refExists(cwd, `refs/heads/${branch}`)) {
    add = [path, branch]
  } else if (await refExists(cwd, `refs/remotes/origin/${branch}`)) {
    start = `origin/${branch}`
    add = ['--track', '-b', branch, path, start]
  } else {
    start = await startPoint(cwd)
    if (start === 'HEAD' && !(await refExists(cwd, 'HEAD'))) return fail('repo_has_no_commits')
    // --no-track: a plain `git push` from the new branch must not target the default branch.
    add = ['--no-track', '-b', branch, path, start]
  }
  if (!(await git(cwd, ['worktree', 'add', ...add], GIT_TREE_TIMEOUT_MS)).ok) {
    // A failing post-checkout hook leaves the new folder behind, which would block every retry. It did not exist
    // before this call, so removing it discards nothing of the user's. A path git already had registered (a folder
    // the user moved away) is left alone: removing that would break the moved folder.
    if (!existing) await git(cwd, ['worktree', 'remove', '--force', path], GIT_TREE_TIMEOUT_MS)
    return fail('git_worktree_add_failed')
  }
  const marker = await markerPath(path)
  if (!marker) return fail('git_worktree_add_failed')
  writeFileSync(marker, `${new Date().toISOString()}\n`)
  return done({ path, branch, start_point: start, reused: false })
}

async function remove(args: string[]): Promise<CommandResult> {
  const [dir, mode] = args
  if (!dir) return fail('invalid_args')
  const force = mode === 'force'
  const roots = rootsImpl()
  if (!existsSync(dir)) {
    try {
      await assertTargetWithinRoots(dir, roots)
    } catch {
      return fail('path_outside_roots')
    }
    return done({ removed: false, branch: null }) // already gone
  }
  let path: string
  try {
    path = (await assertWithinRoots(dir, roots)).realRepo
  } catch {
    return fail('path_outside_roots')
  }
  const worktrees = await listWorktrees(path)
  const target = worktrees.slice(1).find((w) => samePath(w.path, path))
  const marker = target && statSync(join(path, '.git'), { throwIfNoEntry: false })?.isFile() ? await markerPath(path) : null
  if (!target || !marker || !existsSync(marker)) return fail('not_a_session_worktree')

  if (!force) {
    const status = await git(path, [...SHOW_UNTRACKED, 'status', '--porcelain', '--ignored=matching', '-z'])
    if (!status.ok) return fail('git_status_failed')
    // Ignored files (.env, uploads) are deleted with the worktree too, so they count as unsaved work.
    const unsaved = status.out.split('\0').filter(Boolean).filter((entry) => {
      if (!entry.startsWith('!! ')) return true
      // Only a folder that is itself ignored (it ends in '/') is exempt: `matching` lists ignored files one by one,
      // and a file that merely happens to be named `out` is not build output.
      return !(entry.endsWith('/') && DISPOSABLE.has(entry.slice(3, -1).split('/').pop()!))
    })
    if (unsaved.length > 0) return fail('worktree_dirty')
    // Git refuses to remove these without --force, which would also drop commits made inside a submodule.
    const modules = await git(path, ['submodule', 'status'])
    if (modules.ok && modules.out.split('\n').some((line) => line && !line.startsWith('-'))) {
      return fail('worktree_has_submodules')
    }
    // Commits made on a detached HEAD go with the worktree unless some branch or tag holds them.
    if (!target.branch) {
      const held = await git(path, ['for-each-ref', '--count=1', '--contains', 'HEAD', 'refs/heads', 'refs/remotes', 'refs/tags'])
      if (!held.ok || !held.out) return fail('worktree_unreferenced_commits')
    }
  }
  // Run from the main working tree: a process inside the directory blocks its deletion on Windows.
  const rm = await git(worktrees[0]!.path, [...SHOW_UNTRACKED, 'worktree', 'remove', ...(force ? ['--force'] : []), path], GIT_TREE_TIMEOUT_MS)
  return rm.ok ? done({ removed: true, branch: target.branch }) : fail('git_worktree_remove_failed')
}
