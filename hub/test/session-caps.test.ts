/**
 * MSESS-05 - live-session caps per repo and per user.
 *
 * The decision is tested pure. The locking, the run binding and the routes run on real
 * Postgres and are gated on REMO_E2E_DB_URL like supervisor-budget.test.ts.
 */
import { describe, test, expect, beforeAll, beforeEach, afterAll, afterEach } from 'bun:test'
import { randomUUID } from 'node:crypto'

process.env.JWT_SECRET ||= 'x'.repeat(32)
const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL || process.env.DATABASE_URL || 'postgres://localhost:5432/placeholder'

const {
  decideSessionCaps, collectLiveSessions, sessionCapPerRepo, sessionCapPerUser,
  checkSessionCaps, bindOpenRunToSession,
  DEFAULT_SESSION_CAP_PER_REPO, DEFAULT_SESSION_CAP_PER_USER,
} = await import('../src/db/session-caps-dal.ts')

type Row = Parameters<typeof decideSessionCaps>[1][number]
const KEY = 'github://acme/app'
const row = (id: string, over: Partial<Row> = {}): Row => ({
  id, project_dir: '/repo/app', repo_key: KEY, is_rootless: false, is_orchestrator: false,
  session_handle: null, connected: false, ...over,
})
const run = (session_id: string | null, repo_path = '/repo/app') => ({ session_id, repo_path })
const caps = { perRepo: 2, perUser: 3 }

function withEnv(name: string, value: string | undefined, fn: () => void) {
  const old = process.env[name]
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
  try { fn() } finally {
    if (old === undefined) delete process.env[name]
    else process.env[name] = old
  }
}

describe('cap configuration', () => {
  test('defaults, overrides, and no value that switches a cap off', () => {
    for (const bad of [undefined, '', '0', '-1', 'none', 'Infinity', 'NaN', '0.5']) {
      withEnv('REMO_SESSION_CAP_PER_REPO', bad, () => expect(sessionCapPerRepo()).toBe(DEFAULT_SESSION_CAP_PER_REPO))
      withEnv('REMO_SESSION_CAP_PER_USER', bad, () => expect(sessionCapPerUser()).toBe(DEFAULT_SESSION_CAP_PER_USER))
    }
    withEnv('REMO_SESSION_CAP_PER_REPO', '7', () => expect(sessionCapPerRepo()).toBe(7))
    withEnv('REMO_SESSION_CAP_PER_USER', ' 9 ', () => expect(sessionCapPerUser()).toBe(9))
  })
})

describe('decideSessionCaps', () => {
  test('a CLI the host reports and the unbound run that started it count once', () => {
    const sessions = [row('a', { connected: true })]
    const on = (session_id: string | null, supervisor_id: string, reported = false) =>
      ({ session_id, repo_path: '/repo/app', supervisor_id, reported })
    expect(collectLiveSessions(sessions, [on(null, 'h1'), on('a', 'h1', true)]).length).toBe(1)
    // Two unbound runs and one reported CLI: the other run is still pending.
    expect(collectLiveSessions(sessions, [on(null, 'h1'), on(null, 'h1'), on('a', 'h1', true)]).length).toBe(2)
    // A reported extra CLI is never the pending primary start.
    const extra = [row('x', { session_handle: 'h', connected: true })]
    expect(collectLiveSessions(extra, [on(null, 'h1'), on('x', 'h1', true)]).length).toBe(2)
    // Another host's unbound run is another CLI.
    expect(collectLiveSessions(sessions, [on(null, 'h2'), on('a', 'h1', true)]).length).toBe(2)
    // With a run row of its own, the session's report adds nothing and takes no unbound run.
    expect(collectLiveSessions(sessions, [on('a', 'h1'), on(null, 'h1'), on('a', 'h1', true)]).length).toBe(2)
  })

  test('refuses the start past the repo cap and says so', () => {
    const sessions = [row('a'), row('b', { session_handle: 'h1' }), row('c', { session_handle: 'h2' })]
    const d = decideSessionCaps({ sessionId: 'c', repoPath: '/repo/app' }, sessions, [run('a'), run('b')], caps)
    expect(d).toEqual({ ok: false, scope: 'repo', running: 2, cap: 2 })
  })

  test('worktrees of one GitHub repo share its cap; another repo is unaffected', () => {
    const sessions = [row('a'), row('b', { project_dir: '/repo/app-wt1' }), row('z', { project_dir: '/repo/z', repo_key: 'github://acme/z' })]
    const runs = [run('a'), run('b', '/repo/app-wt1')]
    const inventory = new Map([1, 2, 3].map((n) => [`/repo/app-wt${n}`, KEY]))
    const start = { sessionId: null, repoPath: '/repo/app-wt3' }
    expect(decideSessionCaps(start, sessions, runs, caps, inventory)).toMatchObject({ ok: false, scope: 'repo' })
    // Starts on worktrees the hub has no session for yet count too.
    const unbound = [run(null, '/repo/app-wt1'), run(null, '/repo/app-wt2')]
    expect(decideSessionCaps(start, [], unbound, caps, inventory)).toEqual({ ok: false, scope: 'repo', running: 2, cap: 2 })
    expect(decideSessionCaps({ sessionId: 'z', repoPath: '/repo/z' }, sessions, runs, caps).ok).toBe(true)
  })

  test('a session stored without a repo key is charged to the repo the inventory names', () => {
    const inventory = new Map([1, 2, 3].map((n) => [`/repo/app-wt${n}`, KEY]))
    const wt = (n: number, over: Partial<Row> = {}) =>
      row(`wt${n}`, { project_dir: `/repo/app-wt${n}`, repo_key: null, ...over })
    const full = { ok: false, scope: 'repo', running: 2, cap: 2 } as const
    // One connected without an open run, one running.
    const sessions = [wt(1, { connected: true }), wt(2), wt(3)]
    const runs = [run('wt2', '/repo/app-wt2')]
    expect(decideSessionCaps({ sessionId: null, repoPath: '/repo/app-wt3' }, sessions, runs, caps, inventory)).toEqual(full)
    // The started session's own directory names the repo when the caller gives no path.
    expect(decideSessionCaps({ sessionId: 'wt3', repoPath: null }, sessions, runs, caps, inventory)).toEqual(full)
  })

  test('a folder with no GitHub remote is capped by its path', () => {
    const local = { repo_key: null, project_dir: 'C:\\Work\\Site' }
    const sessions = [row('a', local), row('b', { ...local, session_handle: 'h' })]
    const runs = [run('a', 'C:/work/site'), run('b', 'c:/Work/Site/')]
    const d = decideSessionCaps({ sessionId: null, repoPath: 'c:/work/site', additional: true }, sessions, runs, caps)
    expect(d).toMatchObject({ ok: false, scope: 'repo', running: 2 })
  })

  test('refuses past the user cap across repos', () => {
    const sessions = ['a', 'b', 'c'].map((id) => row(id, { project_dir: `/r/${id}`, repo_key: `github://acme/${id}` }))
    const runs = sessions.map((s) => run(s.id, s.project_dir!))
    const d = decideSessionCaps({ sessionId: null, repoPath: '/r/new' }, sessions, runs, caps)
    expect(d).toEqual({ ok: false, scope: 'user', running: 3, cap: 3 })
  })

  test('restarting a live session at the cap is allowed; an additional one is not', () => {
    const sessions = [row('a'), row('b', { session_handle: 'h1' })]
    const runs = [run('a'), run('b')]
    expect(decideSessionCaps({ sessionId: 'b', repoPath: '/repo/app' }, sessions, runs, caps)).toEqual({ ok: true, sessionId: 'b' })
    expect(decideSessionCaps({ sessionId: null, repoPath: '/repo/app' }, sessions, runs, caps)).toEqual({ ok: true, sessionId: 'a' })
    expect(decideSessionCaps({ sessionId: null, repoPath: '/repo/app', additional: true }, sessions, runs, caps).ok).toBe(false)
  })

  test('a path-only start binds to the primary session, never an extra or the orchestrator', () => {
    const sessions = [
      row('orch', { is_orchestrator: true }),
      row('extra', { session_handle: 'h1' }),
      row('primary'),
    ]
    expect(decideSessionCaps({ sessionId: null, repoPath: '/repo/app/' }, sessions, [], caps)).toEqual({ ok: true, sessionId: 'primary' })
    expect(decideSessionCaps({ sessionId: null, repoPath: '/elsewhere' }, sessions, [], caps)).toEqual({ ok: true, sessionId: null })
  })

  test('an owner/repo slug (external heal) counts against that repo', () => {
    const sessions = [row('a'), row('b', { session_handle: 'h1' })]
    const d = decideSessionCaps({ sessionId: null, repoPath: 'Acme/App' }, sessions, [run('a'), run('b')], caps)
    expect(d).toMatchObject({ ok: false, scope: 'repo' })
  })
})

describe('collectLiveSessions', () => {
  test('one unit per session, connected or running, without double counting', () => {
    const sessions = [
      row('both', { connected: true }),
      row('connected-only', { connected: true, project_dir: '/r/2' }),
      row('just-connected', { connected: true, project_dir: '/r/3' }),
      row('offline', { project_dir: '/r/4' }),
      row('orch', { connected: true, is_orchestrator: true, project_dir: '/root' }),
    ]
    const runs = [run('both'), run(null, '/r/3'), run(null, '/r/5'), run('orch', '/root')]
    const ids = collectLiveSessions(sessions, runs).map((e) => e.sessionId)
    expect(ids).toEqual(['both', 'connected-only', 'just-connected', null])
  })
})

describe('worktrees sharing their repo’s primary session', () => {
  const sessions = [row('a', { connected: true })]
  const runs = [run('a'), run('a', '/repo/app-wt1')]
  const inventory = new Map([1, 2].map((n) => [`/repo/app-wt${n}`, KEY]))

  test('each directory is its own CLI, and restarting one of them is still allowed', () => {
    expect(collectLiveSessions(sessions, runs, inventory)).toHaveLength(2)
    expect(decideSessionCaps({ sessionId: null, repoPath: '/repo/app-wt2' }, sessions, runs, caps, inventory))
      .toEqual({ ok: false, scope: 'repo', running: 2, cap: 2 })
    expect(decideSessionCaps({ sessionId: null, repoPath: '/repo/app-wt1' }, sessions, runs, caps, inventory).ok).toBe(true)
    expect(decideSessionCaps({ sessionId: 'a', repoPath: '/repo/app' }, sessions, runs, caps, inventory).ok).toBe(true)
  })

  test('a session whose only CLI is in a worktree does not make its own directory free', () => {
    const wt = [run('a', '/repo/app-wt1'), run('b', '/repo/app-wt2')]
    const two = [row('a'), row('b', { session_handle: 'h' })]
    expect(decideSessionCaps({ sessionId: 'a', repoPath: '/repo/app' }, two, wt, caps, inventory)).toMatchObject({ ok: false, scope: 'repo' })
    // A slug names no directory, so it restarts the session's one CLI.
    expect(decideSessionCaps({ sessionId: 'a', repoPath: 'acme/app' }, two, wt, caps, inventory).ok).toBe(true)
  })

  test('one path on two hosts is two CLIs, and only the target host\u2019s is replaced', () => {
    const two = [row('a')]
    const hosts = [{ ...run('a'), supervisor_id: 'h1' }, { ...run('a'), supervisor_id: 'h2' }]
    expect(collectLiveSessions(two, hosts)).toHaveLength(2)
    const on = (supervisorId: string) => decideSessionCaps({ sessionId: 'a', repoPath: '/repo/app', supervisorId }, two, hosts, { perRepo: 1, perUser: 3 })
    expect(on('h1')).toEqual({ ok: false, scope: 'repo', running: 1, cap: 1 })
  })
})

const maybe = HAS_TEST_DB ? describe : describe.skip

maybe('session caps on real Postgres', () => {
  const userId = randomUUID()
  const keyIds = [`k1-${userId}`, `k2-${userId}`]
  const [h1, h2] = [`s1-${userId}`, `s2-${userId}`]
  let sql: any
  let reserve: any
  let app: any

  const fields = (over: Record<string, unknown> = {}) => ({
    sessionId: null, repoPath: '/repo/app', branch: null, pulled: false, initialPrompt: null, ...over,
  })
  const addSession = async (over: Record<string, any> = {}): Promise<string> => {
    const s = { project_dir: '/repo/app', repo_key: null, status: 'offline', session_handle: null, ...over }
    const acknowledged = s.session_handle ? true : null
    const [r] = await sql`
      INSERT INTO sessions (user_id, name, token_hash, project_dir, repo_key, status, session_handle, concurrent_writes_acknowledged)
      VALUES (${userId}, 't', ${randomUUID()}, ${s.project_dir}, ${s.repo_key}, ${s.status}, ${s.session_handle}, ${acknowledged})
      RETURNING id`
    return r.id
  }

  beforeAll(async () => {
    sql = (await import('../src/db/postgres.ts')).sql
    reserve = (await import('../src/sessions/budget.ts')).reserveSessionSlot
    const { Hono } = await import('hono')
    const { sessions } = await import('../src/api/sessions.ts')
    app = new Hono()
    app.use('*', async (c: any, next: any) => { c.set('userId', userId); await next() })
    app.route('/sessions', sessions)
    await sql`INSERT INTO users (id, email, password_hash, role) VALUES (${userId}, ${userId + '@test.local'}, 'x', 'user')`
    for (const [i, sup] of [h1, h2].entries()) {
      await sql`INSERT INTO api_keys (id, user_id, key_hash, name, purpose) VALUES (${keyIds[i]}, ${userId}, ${randomUUID()}, 'caps', 'host')`
      await sql`INSERT INTO supervisors (id, user_id, api_key_id, hostname, roots, concurrency_budget)
                VALUES (${sup}, ${userId}, ${keyIds[i]}, ${sup}, ARRAY[]::text[], 50)`
    }
  })
  beforeEach(() => {
    process.env.REMO_SESSION_CAP_PER_REPO = '2'
    process.env.REMO_SESSION_CAP_PER_USER = '3'
  })
  afterEach(async () => {
    delete process.env.REMO_SESSION_CAP_PER_REPO
    delete process.env.REMO_SESSION_CAP_PER_USER
    await sql`DELETE FROM session_runs WHERE user_id = ${userId}`
    await sql`DELETE FROM sessions WHERE user_id = ${userId}`
    await sql`UPDATE supervisors SET last_seen_at = now(), concurrency_budget = 50 WHERE user_id = ${userId}`
  })
  afterAll(async () => {
    await sql`DELETE FROM users WHERE id = ${userId}`
    await sql.end({ timeout: 5 })
  })

  test('parallel starts across two hosts admit exactly the user cap', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => reserve(userId, i % 2 ? h1 : h2, fields({ repoPath: `/r/${i}` }))),
    )
    expect(results.filter((r: any) => r.ok).length).toBe(3)
    expect(results.filter((r: any) => !r.ok).every((r: any) => r.reason === 'at_capacity' && r.scope === 'user')).toBe(true)
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM session_runs WHERE user_id = ${userId}`
    expect(n).toBe(3)
  })

  test('parallel starts of extra sessions in one directory admit exactly the repo cap', async () => {
    const ids = [await addSession({ repo_key: KEY })]
    for (let i = 0; i < 3; i++) ids.push(await addSession({ repo_key: KEY, session_handle: randomUUID() }))
    const start = (id: string, i: number) => reserve(userId, i % 2 ? h1 : h2, fields({ sessionId: id }))
    const results = await Promise.all(ids.map(start))
    expect(results.filter((r: any) => r.ok).length).toBe(2)
    expect(results.filter((r: any) => !r.ok).every((r: any) => r.scope === 'repo' && r.running === 2)).toBe(true)
    // A live one can restart at the cap.
    const live = results.findIndex((r: any) => r.ok)
    expect((await start(ids[live]!, live)).ok).toBe(true)
  })

  test('parallel starts on one repo admit exactly the repo cap, and a closed run frees a slot', async () => {
    const start = (i: number) => reserve(userId, i % 2 ? h1 : h2, fields())
    const results = await Promise.all([0, 1, 2, 3, 4].map(start))
    const won = results.filter((r: any) => r.ok)
    expect(won.length).toBe(2)
    expect(results.find((r: any) => !r.ok)).toEqual({ ok: false, reason: 'at_capacity', scope: 'repo', running: 2, cap: 2 })
    await sql`UPDATE session_runs SET ended_at = now() WHERE id = ${won[0].run.id}`
    expect((await start(0)).ok).toBe(true)
    expect((await start(1)).ok).toBe(false)
  })

  test('unbound runs on several worktrees of one repo fill its cap', async () => {
    const { setUserInventory } = await import('../src/ws/supervisor-registry.ts')
    setUserInventory(userId, {
      scanned_at: '', supervisor_id: h1, roots: [],
      repos: [1, 2, 3].map((n) => ({
        local_path: `/repo/wt${n}`, is_git_repo: true, is_worktree: true, worktree_parent_path: '/repo/app',
        git_remote: null, git_origin_github: { owner: 'Acme', repo: 'App' },
      })),
    })
    const start = (n: number) => reserve(userId, h1, fields({ repoPath: `/repo/wt${n}` }))
    expect((await start(1)).ok).toBe(true)
    expect((await start(2)).ok).toBe(true)
    expect(await start(3)).toMatchObject({ ok: false, scope: 'repo', running: 2 })
  })

  test('CLIs a host reports as running count even with no open run', async () => {
    const { registerSupervisor, setSupervisorSessionInventory, unregisterSupervisor } = await import('../src/ws/supervisor-registry.ts')
    const id = await addSession({ project_dir: '/repo/app', repo_key: 'github://acme/app' })
    registerSupervisor({ ws: { send() {}, close() {}, data: {} } as any, supervisorId: h1, userId, apiKeyId: keyIds[0]!, roots: [], hostname: 'h1' })
    try {
      const cli = (project_dir: string) => ({ session_id: id, cli_kind: 'claude' as const, project_dir, started_at: new Date().toISOString(), status: 'running' as const, pid: null, last_activity_at: null })
      setSupervisorSessionInventory(h1, [cli('/repo/app'), cli('/repo/app-wt1')], new Date().toISOString())
      expect(await checkSessionCaps(userId, { sessionId: null, repoPath: '/repo/app', additional: true })).toEqual({ ok: false, scope: 'repo', running: 2, cap: 2 })
      // Ending a run (a refused duplicate start ends one too) says nothing about the
      // CLI already running there: only the host's report frees its slot.
      const [ended] = await sql`
        INSERT INTO session_runs (user_id, session_id, supervisor_id, repo_path)
        VALUES (${userId}, ${id}, ${h1}, '/repo/app-wt1') RETURNING id`
      const { endRun } = await import('../src/db/supervisor-dal.ts')
      await endRun(ended.id, null, 'duplicate_run')
      expect((await checkSessionCaps(userId, { sessionId: null, repoPath: '/repo/app', additional: true })).ok).toBe(false)
    } finally {
      unregisterSupervisor(h1)
    }
  })

  test('a path-only start gets a run bound to the session at that path', async () => {
    const primary = await addSession({ project_dir: 'c:/work/app' })
    const r = await reserve(userId, h1, fields({ repoPath: 'C:\\Work\\App' }))
    const [saved] = await sql`SELECT session_id FROM session_runs WHERE id = ${r.run.id}`
    expect(saved.session_id).toBe(primary)
  })

  test('the host budget still refuses first, with its own scope', async () => {
    await sql`UPDATE supervisors SET concurrency_budget = 1 WHERE id = ${h1}`
    expect((await reserve(userId, h1, fields({ repoPath: '/r/1' }))).ok).toBe(true)
    expect(await reserve(userId, h1, fields({ repoPath: '/r/2' }))).toMatchObject({ ok: false, scope: 'host', running: 1, cap: 1 })
  })

  test('runs left open on a host that is gone do not hold slots; connected sessions without a run do', async () => {
    for (const p of ['/r/1', '/r/2', '/r/3']) expect((await reserve(userId, h1, fields({ repoPath: p }))).ok).toBe(true)
    expect((await reserve(userId, h2, fields({ repoPath: '/r/4' }))).ok).toBe(false)
    await sql`UPDATE supervisors SET last_seen_at = now() - interval '1 hour' WHERE id = ${h1}`
    expect((await checkSessionCaps(userId, { sessionId: null, repoPath: '/r/4' })).ok).toBe(true)
    for (const p of ['/r/5', '/r/6', '/r/7']) await addSession({ project_dir: p, status: 'online' })
    expect(await checkSessionCaps(userId, { sessionId: null, repoPath: '/r/4' })).toMatchObject({ ok: false, scope: 'user' })
  })

  test('a session stuck on thinking since a hub crash stops counting', async () => {
    const id = await addSession({ status: 'thinking' })
    const target = { sessionId: null, repoPath: '/repo/app', additional: true }
    process.env.REMO_SESSION_CAP_PER_REPO = '1'
    await sql`UPDATE sessions SET last_activity = now() WHERE id = ${id}`
    expect((await checkSessionCaps(userId, target)).ok).toBe(false)
    await sql`UPDATE sessions SET last_activity = now() - interval '3 hours' WHERE id = ${id}`
    expect((await checkSessionCaps(userId, target)).ok).toBe(true)
  })

  test('bindOpenRunToSession fills one unambiguous unbound run and nothing else', async () => {
    const first = await reserve(userId, h1, fields({ repoPath: 'C:\\Work\\New' }))
    const session = await addSession({ project_dir: 'c:/work/new' })
    expect(await bindOpenRunToSession(randomUUID(), session, 'c:/work/new')).toBeNull()
    expect(await bindOpenRunToSession(userId, session, 'c:/work/other')).toBeNull()
    expect(await bindOpenRunToSession(userId, session, 'c:/work/new')).toBe(first.run.id)
    expect(await bindOpenRunToSession(userId, session, 'c:/work/new')).toBeNull()

    await sql`INSERT INTO session_runs (user_id, supervisor_id, repo_path) VALUES (${userId}, ${h1}, '/dup'), (${userId}, ${h1}, '/dup')`
    expect(await bindOpenRunToSession(userId, session, '/dup')).toBeNull()
  })

  test('POST /sessions answers 429 with the scope once the caps are full', async () => {
    const post = () => app.request('/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'new', project_dir: '/r/new' }),
    })
    for (const p of ['/r/1', '/r/2', '/r/3']) await reserve(userId, h1, fields({ repoPath: p }))
    const refused = await post()
    expect(refused.status).toBe(429)
    expect((await refused.json()) as any).toEqual({ error: 'at_capacity', scope: 'user', running: 3, cap: 3 })
    await sql`DELETE FROM session_runs WHERE user_id = ${userId}`
    expect((await post()).status).toBe(201)
  })
})
