/** MSESS-07 (WT-01, WT-04): session.worktree_ensure / worktree_remove against real temp git repos. */
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { nativeSupervisorCommands } from '../src/commands/index'
import {
  __setSessionWorktreeRootsForTest, runSessionWorktreeEnsure, runSessionWorktreeRemove,
} from '../src/commands/session-worktree'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'session-wt-')))
const ID = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
let n = 0
let root: string
let repo: string

function sh(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID } })
  if (p.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${p.stderr.toString()}`)
  return p.stdout.toString().trim()
}
function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), file)
  sh(cwd, 'add', '.')
  sh(cwd, 'commit', '-m', file)
  return sh(cwd, 'rev-parse', 'HEAD')
}
const ensure = async (dir: string, branch: string) => {
  const r = await runSessionWorktreeEnsure([dir, branch])
  return r.exit_code === 0 ? JSON.parse(r.snippet!) : { error: r.error }
}
const remove = async (dir: string, mode = '') => {
  const r = await runSessionWorktreeRemove([dir, mode])
  return r.exit_code === 0 ? JSON.parse(r.snippet!) : { error: r.error }
}

beforeEach(() => {
  root = join(base, `root${++n}`)
  repo = join(root, 'app')
  const origin = join(base, `origin${n}.git`)
  mkdirSync(root)
  sh(base, 'init', '--bare', '-b', 'trunk', origin)
  sh(root, 'clone', origin, 'app')
  sh(repo, 'checkout', '-b', 'trunk')
  commit(repo, 'a.txt')
  sh(repo, 'push', '-u', 'origin', 'trunk')
  sh(repo, 'remote', 'set-head', 'origin', 'trunk')
  __setSessionWorktreeRootsForTest(() => [root])
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('session.worktree_ensure', () => {
  test('makes a sibling on a new branch from the remote default, leaving the repo itself alone', async () => {
    const pushed = sh(repo, 'rev-parse', 'HEAD')
    sh(repo, 'checkout', '-b', 'wip')
    commit(repo, 'local.txt')
    const wt = await ensure(repo, 'feat/Login-Fix')
    expect(wt).toEqual({ path: join(root, 'app-feat-login-fix'), branch: 'feat/Login-Fix', start_point: 'origin/trunk', reused: false })
    expect(sh(wt.path, 'rev-parse', 'HEAD')).toBe(pushed)
    expect(sh(wt.path, 'symbolic-ref', '--short', 'HEAD')).toBe('feat/Login-Fix')
    expect(sh(wt.path, 'status', '--porcelain')).toBe('')
    expect(() => sh(wt.path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toThrow()
    expect(sh(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('wip')
  })

  test('a second call returns the same worktree, also when asked from inside another one', async () => {
    const one = await ensure(repo, 'one')
    expect(await ensure(repo, 'one')).toMatchObject({ path: one.path, reused: true })
    expect(await ensure(one.path, 'two')).toMatchObject({ path: join(root, 'app-two'), reused: false })
  })

  test('uses an existing local or remote branch instead of starting over', async () => {
    sh(repo, 'checkout', '-b', 'local-only')
    const localHead = commit(repo, 'l.txt')
    sh(repo, 'checkout', '-b', 'remote-only', 'trunk')
    const remoteHead = commit(repo, 'r.txt')
    sh(repo, 'push', 'origin', 'remote-only')
    sh(repo, 'checkout', 'trunk')
    sh(repo, 'branch', '-D', 'remote-only')

    expect(sh((await ensure(repo, 'local-only')).path, 'rev-parse', 'HEAD')).toBe(localHead)
    const remote = await ensure(repo, 'remote-only')
    expect(remote.start_point).toBe('origin/remote-only')
    expect(sh(remote.path, 'rev-parse', 'HEAD')).toBe(remoteHead)
  })

  test('works in a repo without a remote', async () => {
    const solo = join(root, 'solo')
    sh(root, 'init', '-b', 'main', solo)
    expect(await ensure(solo, 'x')).toEqual({ error: 'repo_has_no_commits' })
    commit(solo, 'a')
    expect(await ensure(solo, 'x')).toMatchObject({ path: join(root, 'solo-x'), start_point: 'HEAD' })
  })

  test('refuses what it must not touch', async () => {
    expect(await ensure(repo, 'trunk')).toEqual({ error: 'branch_checked_out' })
    for (const bad of ['-f', 'a..b', 'x y', 'a.lock', '///']) {
      expect(['invalid_args', 'invalid_branch']).toContain((await ensure(repo, bad)).error)
    }
    mkdirSync(join(root, 'app-taken'))
    expect(await ensure(repo, 'taken')).toEqual({ error: 'worktree_path_exists' })
    // The user's own worktree at that path is not adopted.
    sh(repo, 'worktree', 'add', '-b', 'mine', join(root, 'app-mine'))
    expect(await ensure(repo, 'mine')).toEqual({ error: 'worktree_path_exists' })
    mkdirSync(join(root, 'plain'))
    expect(await ensure(join(root, 'plain'), 'x')).toEqual({ error: 'not_a_git_repo' })
    expect(await ensure(base, 'x')).toEqual({ error: 'path_outside_roots' })
    // The repo is itself the root, so its sibling is outside.
    __setSessionWorktreeRootsForTest(() => [repo])
    expect(await ensure(repo, 'x')).toEqual({ error: 'worktree_outside_roots' })
  })
})

describe('session.worktree_remove', () => {
  test('removes its own clean worktree, keeps the branch, and is repeatable', async () => {
    const wt = await ensure(repo, 'gone')
    const head = commit(wt.path, 'work.txt')
    expect(await remove(wt.path)).toEqual({ removed: true, branch: 'gone' })
    expect(existsSync(wt.path)).toBe(false)
    expect(sh(repo, 'rev-parse', 'gone')).toBe(head)
    expect(await remove(wt.path)).toEqual({ removed: false, branch: null })
  })

  test('keeps uncommitted work and unreferenced commits unless forced', async () => {
    const wt = await ensure(repo, 'busy')
    writeFileSync(join(wt.path, 'new.txt'), 'x')
    expect(await remove(wt.path)).toEqual({ error: 'worktree_dirty' })
    sh(wt.path, 'checkout', '--detach')
    commit(wt.path, 'new.txt')
    expect(await remove(wt.path)).toEqual({ error: 'worktree_unreferenced_commits' })
    expect(existsSync(wt.path)).toBe(true)
    expect(await remove(wt.path, 'force')).toMatchObject({ removed: true })
    expect(existsSync(wt.path)).toBe(false)
  })

  test('untracked files git is told to hide, and ignored files, are unsaved work', async () => {
    const wt = await ensure(repo, 'hidden')
    sh(repo, 'config', 'status.showUntrackedFiles', 'no')
    writeFileSync(join(wt.path, 'notes.txt'), 'x')
    expect(await remove(wt.path)).toEqual({ error: 'worktree_dirty' })
    rmSync(join(wt.path, 'notes.txt'))
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '.env\nnode_modules/\n')
    writeFileSync(join(wt.path, '.env'), 'x')
    expect(await remove(wt.path)).toEqual({ error: 'worktree_dirty' })
    rmSync(join(wt.path, '.env'))
    // Dependencies and build output can be rebuilt.
    mkdirSync(join(wt.path, 'node_modules'))
    writeFileSync(join(wt.path, 'node_modules', 'dep.js'), 'x')
    expect(await remove(wt.path)).toMatchObject({ removed: true })
  })

  test('an ignored file is kept however its folder or name looks like build output', async () => {
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '*.env\n*.local\ncoverage\n')
    for (const [branch, file] of [['c1', 'out/prod.env'], ['c2', 'src/build/signing.local'], ['c3', 'coverage']]) {
      const wt = await ensure(repo, branch!)
      mkdirSync(dirname(join(wt.path, file!)), { recursive: true })
      writeFileSync(join(wt.path, file!), 'x')
      expect(await remove(wt.path)).toEqual({ error: 'worktree_dirty' })
    }
  })

  test('a failed add leaves a worktree the user moved away still working', async () => {
    const wt = await ensure(repo, 'moved')
    // On another branch by now, so the hub's branch is free to ask for again.
    sh(wt.path, 'checkout', '-b', 'kept')
    renameSync(wt.path, join(root, 'elsewhere'))
    expect((await ensure(repo, 'moved')).error).toBe('git_worktree_add_failed')
    expect(sh(repo, 'worktree', 'list')).toContain('app-moved')
  })

  test('a failing post-checkout hook leaves no folder behind, so a retry can work', async () => {
    const hook = join(repo, '.git', 'hooks', 'post-checkout')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    expect(await ensure(repo, 'hooked')).toEqual({ error: 'git_worktree_add_failed' })
    expect(existsSync(join(root, 'app-hooked'))).toBe(false)
    rmSync(hook)
    expect(await ensure(repo, 'hooked')).toMatchObject({ path: join(root, 'app-hooked'), reused: false })
  })

  test('never deletes a directory it did not create, even when forced', async () => {
    const mine = join(root, 'app-mine')
    sh(repo, 'worktree', 'add', '-b', 'mine', mine)
    const inside = join((await ensure(repo, 'sub')).path, 'nested')
    mkdirSync(inside)
    for (const dir of [repo, mine, inside, root]) {
      expect(await remove(dir, 'force')).toEqual({ error: 'not_a_session_worktree' })
      expect(existsSync(dir)).toBe(true)
    }
    expect(await remove(base, 'force')).toEqual({ error: 'path_outside_roots' })
  })
})

test('the commands are not advertised, so a scheduled task cannot name them', () => {
  expect(nativeSupervisorCommands().filter((c) => c.name.startsWith('session.worktree'))).toEqual([])
})
