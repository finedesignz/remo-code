// Shared session-list selector contract (web/src/lib/session-list).
//
// Guards the two regressions it fixes:
//   1. Worktree collapse — one row per repo_key, never a `<repo>-<slug>`
//      worktree dir as its own entry; canonical (non-worktree) session wins.
//   2. Connected-first ordering + orchestrator pinned to the top.
import { describe, expect, test } from 'bun:test'
import {
  collapseWorktrees,
  sortConnectedFirst,
  repoSessionList,
  isSessionOnline,
  isWorktreeOrNonCanonicalRepo,
  nestByRepo,
  repoRowSessions,
  sessionTitle,
  siblingLabel,
} from '../src/lib/session-list'
import type { CodeSession } from '../src/hooks/useSessions'

function mk(p: Partial<CodeSession>): CodeSession {
  return {
    id: p.id ?? Math.random().toString(36).slice(2),
    name: p.name ?? 'sess',
    project_dir: p.project_dir ?? null,
    status: p.status ?? 'offline',
    last_activity: p.last_activity ?? null,
    created_at: '',
    ...p,
  } as CodeSession
}

describe('collapseWorktrees', () => {
  test('collapses worktree sessions into the one canonical repo entry', () => {
    const canonical = mk({
      id: 'main', repo_key: 'github://acme/app', project_dir: 'C:/gh/app',
      local_paths: [{ local_path: 'C:/gh/app', branch: 'main', is_worktree: false, canonical: true }],
    })
    const worktree = mk({
      id: 'wt', repo_key: 'github://acme/app', project_dir: 'C:/gh/app-feat-x',
      local_paths: [{ local_path: 'C:/gh/app-feat-x', branch: 'feat/x', is_worktree: true, canonical: false }],
    })
    const out = collapseWorktrees([worktree, canonical])
    expect(out).toHaveLength(1)
    expect(out[0].id).toBe('main')              // canonical kept
    expect(out[0].project_dir).toBe('C:/gh/app') // never the `…-feat-x` worktree dir
  })

  test('keeps null-repo_key (local-only) sessions distinct, keyed by id', () => {
    const a = mk({ id: 'a', repo_key: null, project_dir: 'C:/x' })
    const b = mk({ id: 'b', repo_key: null, project_dir: 'C:/y' })
    expect(collapseWorktrees([a, b])).toHaveLength(2)
  })

  test('non-array input is tolerated', () => {
    // @ts-expect-error — defensive runtime guard
    expect(collapseWorktrees(null)).toEqual([])
  })
})

describe('sortConnectedFirst', () => {
  test('online (online/thinking/active) sessions sort before offline', () => {
    const offline = mk({ id: 'off', name: 'zzz', status: 'offline' })
    const online = mk({ id: 'on', name: 'aaa', status: 'online' })
    const thinking = mk({ id: 'tk', name: 'mmm', status: 'thinking' })
    const out = sortConnectedFirst([offline, online, thinking])
    expect(out.map((s) => s.id).slice(0, 2).sort()).toEqual(['on', 'tk'])
    expect(out[2].id).toBe('off')
  })

  test('the supervisor `active` flag counts as online', () => {
    expect(isSessionOnline(mk({ status: 'offline', active: true }))).toBe(true)
    expect(isSessionOnline(mk({ status: 'offline' }))).toBe(false)
  })
})

describe('repoSessionList', () => {
  test('collapses worktrees, sorts connected-first, pins orchestrator to top', () => {
    const orch = mk({ id: 'orch', name: 'orchestrator', status: 'online', is_orchestrator: true })
    const onlineRepo = mk({ id: 'r1', name: 'beta', status: 'online', repo_key: 'github://acme/beta' })
    const onlineRepoWt = mk({
      id: 'r1wt', status: 'online', repo_key: 'github://acme/beta',
      project_dir: 'C:/gh/beta-feat', local_paths: [{ local_path: 'C:/gh/beta-feat', branch: 'f', is_worktree: true, canonical: false }],
    })
    const offlineRepo = mk({ id: 'r2', name: 'alpha', status: 'offline', repo_key: 'github://acme/alpha' })

    const out = repoSessionList([offlineRepo, onlineRepoWt, onlineRepo, orch])
    expect(out[0].id).toBe('orch')                    // orchestrator pinned
    expect(out.map((s) => s.id)).not.toContain('r1wt') // worktree collapsed away
    expect(out[1].id).toBe('r1')                       // online before offline
    expect(out[out.length - 1].id).toBe('r2')          // offline last
  })
})

// Connections repo-list worktree filter (settings repo table). The hub enriches
// the legacy scan shape with is_worktree / is_canonical from repo_inventory; the
// web hides worktrees + non-canonical sibling clones, keeps the canonical clone.
describe('isWorktreeOrNonCanonicalRepo (Connections filter)', () => {
  test('hides a git worktree entry', () => {
    expect(isWorktreeOrNonCanonicalRepo({ is_worktree: true, is_canonical: false })).toBe(true)
  })
  test('hides a non-canonical branch-checkout sibling clone', () => {
    expect(isWorktreeOrNonCanonicalRepo({ is_worktree: false, is_canonical: false })).toBe(true)
  })
  test('keeps the canonical clone', () => {
    expect(isWorktreeOrNonCanonicalRepo({ is_worktree: false, is_canonical: true })).toBe(false)
  })
  test('keeps legacy/unenriched entries (flags absent → shown)', () => {
    expect(isWorktreeOrNonCanonicalRepo({})).toBe(false)
  })
  test('filters a mixed list down to the canonical only', () => {
    const repos = [
      { path: 'C:/gh/app', is_worktree: false, is_canonical: true },        // canonical → keep
      { path: 'C:/gh/app-feat-x', is_worktree: true, is_canonical: false }, // worktree → hide
      { path: 'C:/gh/app-fix-y', is_worktree: false, is_canonical: false }, // sibling clone → hide
    ]
    const visible = repos.filter((r) => !isWorktreeOrNonCanonicalRepo(r))
    expect(visible.map((r) => r.path)).toEqual(['C:/gh/app'])
  })
})

describe('several sessions per repo', () => {
  const REPO = { repo_key: 'github://acme/app', github_owner: 'acme', github_repo: 'app', status: 'online', hostname: 'desk' }
  const primary = mk({ id: 'p', name: 'app', project_dir: 'C:/gh/app', ...REPO })
  const second = mk({ id: 's2', name: 'app #2', project_dir: 'C:/gh/app', session_handle: 'h2', ...REPO })
  const tenth = mk({ id: 's10', name: 'app #10', project_dir: 'C:/gh/app-x', session_handle: 'h10', ...REPO })
  const other = mk({ id: 'o', name: 'zeta', project_dir: 'C:/gh/zeta', status: 'online', repo_key: 'github://acme/zeta', github_owner: 'acme', github_repo: 'zeta' })
  const ids = (list: CodeSession[]) => list.map((s) => s.id)

  test('additional sessions are never collapsed, and follow their primary in number order', () => {
    expect(ids(repoSessionList([other, tenth, second, primary]))).toEqual(['p', 's2', 's10', 'o'])
  })

  test('titles: a chosen name wins, otherwise the primary shows its repo', () => {
    const renamed = { ...primary, name: 'Release', name_is_custom: true }
    expect([primary, second, renamed].map(sessionTitle)).toEqual(['acme/app', 'app #2', 'Release'])
    expect([primary, second, renamed].map(siblingLabel)).toEqual(['app', 'app #2', 'Release'])
  })

  test('one heading per repo that has several sessions; other rows stay as they are', () => {
    const cloud = mk({ id: 'c', repo_key: 'github://acme/app', cloud_session_id: 'cse_1' })
    const nests = nestByRepo([tenth, second, primary, other, cloud])
    expect(nests.map((n) => [n.label, ids(n.sessions)])).toEqual([
      ['acme/app', ['p', 's2', 's10']], [null, ['o']], [null, ['c']],
    ])
  })

  test('a folder without a GitHub repo nests by directory', () => {
    const a = mk({ id: 'a', project_dir: 'D:/work' })
    const b = mk({ id: 'b', name: 'work #2', project_dir: 'D:/work', session_handle: 'h' })
    expect(nestByRepo([a, b]).map((n) => [n.label, ids(n.sessions)])).toEqual([['work', ['a', 'b']]])
  })

  test('Connections row: all sessions of the repo on that machine, none while there is only the primary', () => {
    const repo = { ident: 'github://acme/app', path: 'c:\\gh\\app', hostname: 'DESK' }
    const elsewhere = { ...second, id: 'e', hostname: 'laptop' }
    expect(ids(repoRowSessions([other, tenth, elsewhere, second, primary], repo))).toEqual(['p', 's2', 's10'])
    expect(repoRowSessions([primary, other, elsewhere], repo)).toEqual([])
    // The hub cannot see the GitHub repo, so the row only knows its path.
    expect(ids(repoRowSessions([tenth, second, primary], { ...repo, ident: 'path://c:/gh/app' }))).toEqual(['p', 's2', 's10'])
  })
})
