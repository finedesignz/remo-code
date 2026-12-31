/**
 * MSESS-07 (WT-01..04): a second session on a repo, in a worktree of its own. Real Postgres in a
 * throwaway schema, the real routes, and the supervisor's real worktree commands on temp git repos;
 * only the socket between them is faked. Gated on REMO_E2E_DB_URL.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test'
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { getHandler } from '../../supervisor/src/commands/index.ts'
import { __setSessionWorktreeRootsForTest } from '../../supervisor/src/commands/session-worktree.ts'
import { listBranches } from '../../supervisor/src/git-ops.ts'
import { assertWithinRoots, SandboxEscapeError } from '../../supervisor/src/sandbox.ts'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip
const SCHEMA = `msess_wt_${process.pid}_${Date.now()}`

if (HAS_TEST_DB) {
  const u = new URL(process.env.REMO_E2E_DB_URL!)
  u.searchParams.set('search_path', SCHEMA)
  process.env.DATABASE_URL = u.toString()
}

const base = realpathSync(mkdtempSync(join(tmpdir(), 'msess-wt-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))

function git(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })
  if (p.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${p.stderr.toString()}`)
  return p.stdout.toString().trim()
}

maybe('another session on the same repo (real Postgres, isolated schema)', () => {
  let admin: any
  let sql: any
  let registry: typeof import('../src/ws/supervisor-registry.ts')
  let ext: typeof import('../src/ext/supervisor-read.ts')
  let agent: typeof import('../src/ws/agent.ts')
  let app: Hono
  let userId: string
  let primaryId: string
  let supId: string
  let apiKeyId: string
  let repo: string
  let frames: any[]
  let fakeRoots: string[]
  let gateError: string | null
  let n = 0
  const agentSockets: any[] = []

  beforeAll(async () => {
    const postgres = (await import('postgres')).default
    admin = postgres(process.env.REMO_E2E_DB_URL!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`)
    ;({ sql } = await import('../src/db/postgres.ts'))
    const { runMigrations } = await import('../src/db/migrate.ts')
    await runMigrations()
    registry = await import('../src/ws/supervisor-registry.ts')
    ext = await import('../src/ext/supervisor-read.ts')
    agent = await import('../src/ws/agent.ts')
    const { sessions } = await import('../src/api/sessions.ts')
    const { supervisors } = await import('../src/api/supervisors.ts')
    app = new Hono()
    app.use('*', async (c, next) => { c.set('userId' as never, (c.req.header('x-user') ?? userId) as never); await next() })
    app.route('/api/sessions', sessions)
    app.route('/api/supervisors', supervisors)
  }, 120_000)

  afterAll(async () => {
    try { await sql?.end() } catch {}
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
      await admin.end()
    }
  })

  const connectSupervisor = (capabilities: string[] = ['session_handle']) => {
    const ws: any = {
      close() {},
      send(raw: string) {
        const msg = JSON.parse(raw)
        frames.push(msg)
        if (msg.type === 'run_command') {
          void getHandler(msg.command)!(msg.args).then((r) =>
            ext.handleExtRunEvent(supId, userId, { type: 'run_finished', run_id: msg.run_id, ...r }))
        } else if (msg.type === 'repo.list_branches') {
          void (async () => {
            // The real gate the supervisor runs before this command.
            try {
              if (gateError) throw new Error(gateError)
              await assertWithinRoots(msg.repo_path, fakeRoots)
            } catch (err) {
              const error = err instanceof SandboxEscapeError ? 'sandbox_escape' : (err as Error).message
              return registry.resolveRequest(supId, msg.req_id, { type: 'repo.op_result', ok: false, error })
            }
            registry.resolveRequest(supId, msg.req_id, { type: 'repo.op_result', ok: true, data: await listBranches(msg.repo_path) })
          })()
        }
      },
    }
    registry.registerSupervisor({ ws, supervisorId: supId, userId, apiKeyId, roots: [join(repo, '..')], hostname: 'pc', capabilities })
  }

  beforeEach(async () => {
    await sql`DELETE FROM users`
    frames = []
    const root = join(base, `root${++n}`)
    mkdirSync(root)
    repo = join(root, 'app')
    git(root, 'init', '-b', 'main', repo)
    writeFileSync(join(repo, 'a.txt'), 'a')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'a')
    __setSessionWorktreeRootsForTest(() => [root])
    fakeRoots = [root]
    gateError = null

    const { hashToken } = await import('../src/lib/crypto.ts')
    userId = (await sql`INSERT INTO users (email, password_hash) VALUES ('u@example.com', 'x') RETURNING id`)[0].id
    apiKeyId = (await sql`INSERT INTO api_keys (user_id, name, key_hash) VALUES (${userId}, 'k', ${await hashToken('remo_test_key')}) RETURNING id`)[0].id
    supId = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname, roots) VALUES (${userId}, ${apiKeyId}, 'pc', ${[root]}) RETURNING id`)[0].id
    primaryId = (await sql`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, hostname, repo_key, github_owner, github_repo, status)
      VALUES (${userId}, 'acme/app', ${repo}, 't', 'pc', 'github://acme/app', 'acme', 'app', 'online') RETURNING id`)[0].id
    connectSupervisor()
  })

  afterEach(async () => {
    registry.unregisterSupervisor(supId)
    const { unregisterChannel } = await import('../src/ws/registry.ts')
    for (const ws of agentSockets.splice(0)) {
      clearInterval(ws.data.heartbeatTimer)
      if (ws.data.sessionId) unregisterChannel(ws.data.sessionId)
    }
  })

  const call = async (method: string, path: string, body: object = {}, user = userId) => {
    const res = await app.request(path, {
      method, headers: { 'content-type': 'application/json', 'x-user': user }, body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() as any }
  }
  const add = (body: object = {}, id = primaryId, user = userId) => call('POST', `/api/sessions/${id}/additional`, body, user)
  const removeWorktree = (id: string, body: object = {}) => call('POST', `/api/sessions/${id}/worktree/remove`, body)
  const sessionCount = async () => Number((await sql`SELECT count(*) AS n FROM sessions WHERE deleted_at IS NULL`)[0].n)
  const connectAgent = async (dir: string, handle: string) => {
    const ws: any = {
      data: { authenticated: false, messageCount: 0, windowStart: Date.now() },
      closed: null, send() {}, close(code: number, reason: string) { this.closed = { code, reason } },
    }
    agentSockets.push(ws)
    await agent.handleAgentMessage(ws, JSON.stringify({ type: 'auth', api_key: 'remo_test_key', project_dir: dir, hostname: 'pc', session_handle: handle }))
    return ws
  }

  test('the default is a new worktree, and two of them hold live sessions of one repo at once', async () => {
    const one = await add()
    expect(one.status).toBe(201)
    expect(one.body).toMatchObject({ name: 'app #2', hostname: 'pc', shares_tree: false })
    expect(one.body.hub_worktree).toEqual({ path: one.body.project_dir, branch: expect.stringMatching(/^session\/[0-9a-f]{8}$/) })
    const two = await add({ branch: 'feat/login', name: 'Login' })
    expect(two.body).toMatchObject({ name: 'Login', project_dir: `${repo}-feat-login`, hub_worktree: { branch: 'feat/login' } })
    expect((await add({ branch: 'third' })).body.name).toBe('app #3')
    expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('main')

    for (const r of [one, two]) {
      const [row] = await sql`SELECT session_handle, repo_key, concurrent_writes_acknowledged AS ack FROM sessions WHERE id = ${r.body.session_id}`
      expect(row).toMatchObject({ repo_key: 'github://acme/app', ack: false })
      const ws = await connectAgent(r.body.project_dir, row.session_handle)
      expect([ws.closed, ws.data.sessionId]).toEqual([null, r.body.session_id])
    }
    const live = await sql`SELECT id FROM sessions WHERE repo_key = 'github://acme/app' AND status = 'online'`
    expect(live.map((r: any) => r.id).sort()).toEqual([primaryId, one.body.session_id, two.body.session_id].sort())
  })

  test('sharing the directory needs the acknowledgement and never switches the branch', async () => {
    const refused = await add({ mode: 'same_dir' })
    expect(refused).toMatchObject({ status: 409, body: { error: 'shared_tree_ack_required', occupants: 1, offer: 'worktree' } })
    const conflict = await add({ mode: 'same_dir', branch: 'other', acknowledge_shared_tree: true })
    expect(conflict).toMatchObject({ status: 409, body: { error: 'branch_conflict', current_branch: 'main', offer: 'worktree' } })
    expect(await sessionCount()).toBe(1)
    expect(await add({ mode: 'same_dir', branch: 'main', acknowledge_shared_tree: true }))
      .toMatchObject({ status: 201, body: { project_dir: repo, shares_tree: true, hub_worktree: null } })
    expect(frames.filter((f) => f.type === 'run_command')).toEqual([])
  })

  test('a start on another branch is refused while a session is live in the directory', async () => {
    const start = (body: object) => call('POST', `/api/supervisors/${supId}/start`, { repo_path: repo, ...body })
    const started = () => frames.filter((f) => f.type === 'session.start').length
    expect(await start({ branch: 'other' })).toMatchObject({ status: 409, body: { error: 'branch_conflict', offer: 'worktree' } })
    expect(started()).toBe(0)
    expect((await sql`SELECT id FROM session_runs`)).toHaveLength(0)
    expect((await start({ branch: 'main' })).status).toBe(200)
    await sql`DELETE FROM session_runs`
    await sql`UPDATE sessions SET status = 'offline'`
    expect((await start({ branch: 'other' })).status).toBe(200)
    expect(started()).toBe(2)
  })

  test('refusals leave no session and no worktree behind', async () => {
    const other = (await sql`INSERT INTO users (email, password_hash) VALUES ('o@example.com', 'x') RETURNING id`)[0].id
    expect(await add({}, primaryId, other)).toMatchObject({ status: 404, body: { error: 'session_not_found' } })
    expect(await add({ branch: 'main' })).toMatchObject({ status: 409, body: { error: 'branch_checked_out' } })
    expect(await add({ branch: 'a..b' })).toMatchObject({ status: 400, body: { error: 'invalid_branch' } })

    process.env.REMO_SESSION_CAP_PER_REPO = '1'
    try {
      expect(await add()).toMatchObject({ status: 429, body: { error: 'at_capacity', scope: 'repo' } })
    } finally {
      delete process.env.REMO_SESSION_CAP_PER_REPO
    }
    connectSupervisor([])
    expect(await add()).toMatchObject({ status: 409, body: { error: 'supervisor_update_required' } })
    registry.unregisterSupervisor(supId)
    expect(await add()).toMatchObject({ status: 409, body: { error: 'supervisor_offline' } })
    expect(await sessionCount()).toBe(1)
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  test('the session is made on the machine asked for, not the one the base session is recorded on', async () => {
    // One repo on two hosts: the primary row is shared and recorded on the other one.
    await sql`UPDATE sessions SET hostname = 'other-pc' WHERE id = ${primaryId}`
    expect(await add()).toMatchObject({ status: 409, body: { error: 'supervisor_offline' } })
    const made = await add({ supervisor_id: supId })
    expect(made).toMatchObject({ status: 201, body: { hostname: 'pc' } })
    const [row] = await sql`SELECT hostname FROM sessions WHERE id = ${made.body.session_id}`
    expect(row.hostname).toBe('pc')
  })

  test('a machine that is offline or not this account\'s is refused, never swapped for another', async () => {
    const other = (await sql`INSERT INTO users (email, password_hash) VALUES ('o2@example.com', 'x') RETURNING id`)[0].id
    const key = (await sql`INSERT INTO api_keys (user_id, name, key_hash) VALUES (${other}, 'k2', 'h2') RETURNING id`)[0].id
    const theirs = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname) VALUES (${other}, ${key}, 'pc') RETURNING id`)[0].id
    const key2 = (await sql`INSERT INTO api_keys (user_id, name, key_hash, purpose) VALUES (${userId}, 'k3', 'h3', 'host') RETURNING id`)[0].id
    const offline = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname) VALUES (${userId}, ${key2}, 'laptop') RETURNING id`)[0].id
    // Online, so only ownership can refuse it.
    registry.registerSupervisor({ ws: { close() {}, send: (raw: string) => frames.push(JSON.parse(raw)) } as any, supervisorId: theirs, userId: other, apiKeyId: key, roots: ['/'], hostname: 'pc', capabilities: ['session_handle'] })
    for (const supervisor_id of [theirs, offline]) {
      expect(await add({ supervisor_id })).toMatchObject({ status: 409, body: { error: 'supervisor_offline' } })
    }
    expect(await sessionCount()).toBe(1)
    expect(frames.filter((f) => f.type === 'run_command')).toEqual([])
    registry.unregisterSupervisor(theirs)
  })

  test('with two machines of one name, the session starts on the one asked for', async () => {
    const key = (await sql`INSERT INTO api_keys (user_id, name, key_hash, purpose) VALUES (${userId}, 'k4', 'h4', 'host') RETURNING id`)[0].id
    const twin = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname, last_seen_at) VALUES (${userId}, ${key}, 'pc', now() + interval '1 hour') RETURNING id`)[0].id
    const twinFrames: any[] = []
    registry.registerSupervisor({ ws: { close() {}, send: (raw: string) => twinFrames.push(JSON.parse(raw)) } as any, supervisorId: twin, userId, apiKeyId: key, roots: [join(repo, '..')], hostname: 'pc', capabilities: ['session_handle'] })
    try {
      const made = await add({ supervisor_id: supId })
      expect(made.status).toBe(201)
      expect((await call('POST', `/api/sessions/${made.body.session_id}/launch`, { supervisor_id: supId })).status).toBe(202)
      expect(frames.filter((f) => f.type === 'session.start')).toHaveLength(1)
      expect(twinFrames.filter((f) => f.type === 'session.start')).toEqual([])
    } finally {
      registry.unregisterSupervisor(twin)
    }
  })

  test('a start is refused on a machine that does not have the session\'s hostname', async () => {
    const made = await add()
    await sql`UPDATE sessions SET hostname = 'other-pc' WHERE id = ${made.body.session_id}`
    expect(await call('POST', `/api/sessions/${made.body.session_id}/launch`, { supervisor_id: supId }))
      .toMatchObject({ status: 409, body: { error: 'supervisor_offline' } })
    expect(frames.filter((f) => f.type === 'session.start')).toEqual([])
  })

  test('the machine asked for decides whether the folder is inside its roots, links resolved', async () => {
    const share = () => add({ mode: 'same_dir', supervisor_id: supId, acknowledge_shared_tree: true })
    for (const roots of [[], [join(base, 'elsewhere')]]) {
      fakeRoots = roots
      expect(await share()).toMatchObject({ status: 409, body: { error: 'path_outside_roots' } })
    }
    // Any other failure of the gate is not an acceptance.
    fakeRoots = [join(repo, '..')]
    gateError = 'sandbox_check_failed'
    expect(await share()).toMatchObject({ status: 502, body: { error: 'folder_check_failed' } })
    gateError = null
    expect(await sessionCount()).toBe(1)
    // A root that is a link to the real folder: the recorded path is not under it as text.
    const link = join(base, `link${n}`)
    symlinkSync(join(repo, '..'), link)
    fakeRoots = [link]
    expect((await share()).status).toBe(201)
  })

  test('a folder without git can be shared on the machine asked for', async () => {
    const plain = join(repo, '..', 'plain')
    mkdirSync(plain)
    await sql`UPDATE sessions SET project_dir = ${plain} WHERE id = ${primaryId}`
    expect((await add({ mode: 'same_dir', supervisor_id: supId, acknowledge_shared_tree: true })).status).toBe(201)
  })

  test('a folder in use on this machine needs the acknowledgement when its row is recorded on another', async () => {
    await sql`UPDATE sessions SET hostname = 'other-pc' WHERE id = ${primaryId}`
    await sql`INSERT INTO session_runs (user_id, supervisor_id, session_id, repo_path) VALUES (${userId}, ${supId}, ${primaryId}, ${repo})`
    expect(await add({ mode: 'same_dir', supervisor_id: supId }))
      .toMatchObject({ status: 409, body: { error: 'shared_tree_ack_required', occupants: 1 } })
  })

  test('an extra session gets no looser permissions than the one it was started from', async () => {
    await sql`UPDATE sessions SET dangerously_skip_permissions = false WHERE id = ${primaryId}`
    const { session_id } = (await add()).body
    const [row] = await sql`SELECT dangerously_skip_permissions AS skip FROM sessions WHERE id = ${session_id}`
    expect(row.skip).toBe(false)
  })

  test('worktrees of a repo with no repo key share its cap and count up their names', async () => {
    await sql`UPDATE sessions SET repo_key = NULL, github_owner = NULL, github_repo = NULL WHERE id = ${primaryId}`
    const one = (await add()).body
    const two = (await add({}, one.session_id)).body
    expect([one.name, two.name]).toEqual(['app #2', 'app #3'])
    await sql`UPDATE sessions SET status = 'online' WHERE id IN (${one.session_id}, ${two.session_id})`
    process.env.REMO_SESSION_CAP_PER_REPO = '3'
    try {
      expect(await add()).toMatchObject({ status: 429, body: { error: 'at_capacity', scope: 'repo' } })
    } finally {
      delete process.env.REMO_SESSION_CAP_PER_REPO
    }
  })

  test('launching an extra session starts that session, not the primary', async () => {
    const { session_id, project_dir } = (await add()).body
    const [{ session_handle }] = await sql`SELECT session_handle FROM sessions WHERE id = ${session_id}`
    expect((await call('POST', `/api/sessions/${session_id}/launch`)).status).toBe(202)
    expect(frames.find((f) => f.type === 'session.start')).toMatchObject({ repo_path: project_dir, session_handle })
  })

  test('one worktree goes to one session', async () => {
    const results = await Promise.all([add({ branch: 'x' }), add({ branch: 'x' })])
    expect(results.map((r) => r.status).sort()).toEqual([201, 409])
    expect(existsSync(`${repo}-x`)).toBe(true)
    expect(await sessionCount()).toBe(2)
  })

  test('deleting a session offers its worktree, which goes only when it is clean and unused', async () => {
    const { session_id: id, project_dir: dir } = (await add({ branch: 'done' })).body
    expect((await removeWorktree(id)).body.error).toBe('session_not_deleted')
    expect((await call('DELETE', `/api/sessions/${id}`)).body).toEqual({ ok: true, hub_worktree: { path: dir, branch: 'done' } })
    expect(existsSync(dir)).toBe(true)

    // The CLI is still on its way out.
    const inventory = registry.getSupervisor(supId)!.sessionInventory as any[]
    inventory.push({ session_id: id })
    expect((await removeWorktree(id)).body.error).toBe('session_still_running')
    inventory.pop()

    // Reopening the branch hands the kept worktree to a new session.
    const again = (await add({ branch: 'done' })).body
    expect(again.project_dir).toBe(dir)
    expect((await removeWorktree(id)).body.error).toBe('worktree_in_use')
    await call('DELETE', `/api/sessions/${again.session_id}`)

    writeFileSync(join(dir, 'unsaved.txt'), 'x')
    expect(await removeWorktree(again.session_id)).toMatchObject({ status: 409, body: { error: 'worktree_dirty' } })
    expect(await removeWorktree(again.session_id, { force: true })).toEqual({ status: 200, body: { removed: true, kept_branch: 'done' } })
    expect(existsSync(dir)).toBe(false)
    expect(git(repo, 'branch', '--list', 'done')).toContain('done')
    expect((await removeWorktree(again.session_id)).status).toBe(404)
  })

  test('a CLI running in the worktree keeps it, even with force', async () => {
    const { session_id: id, project_dir: dir } = (await add({ branch: 'busy' })).body
    await call('DELETE', `/api/sessions/${id}`)
    // The same folder started by path: its run belongs to no session with this directory.
    expect((await call('POST', `/api/supervisors/${supId}/start`, { repo_path: dir })).status).toBe(200)
    expect((await removeWorktree(id, { force: true })).body.error).toBe('worktree_in_use')
    await sql`DELETE FROM session_runs`
    const inventory = registry.getSupervisor(supId)!.sessionInventory as any[]
    inventory.push({ session_id: primaryId, project_dir: join(dir, 'sub'), status: 'running' })
    expect((await removeWorktree(id, { force: true })).body.error).toBe('worktree_in_use')
    expect(existsSync(dir)).toBe(true)
    inventory.pop()
    expect((await removeWorktree(id)).status).toBe(200)
  })

  test('a heal on an idle directory does not take its own reservation for a live session', async () => {
    await sql`UPDATE sessions SET status = 'offline'`
    const healed = await call('POST', '/api/sessions/heal', { repo, branch: 'other', prompt: 'fix it' })
    expect(healed.status).toBe(202)
    expect(frames.filter((f) => f.type === 'session.start')).toHaveLength(1)
  })

  test("a directory that is the user's own is never offered or removed", async () => {
    const shared = (await add({ mode: 'same_dir', acknowledge_shared_tree: true })).body.session_id
    for (const id of [shared, primaryId]) {
      expect((await call('DELETE', `/api/sessions/${id}`)).body.hub_worktree).toBeNull()
      expect(await removeWorktree(id, { force: true })).toMatchObject({ status: 404, body: { error: 'no_hub_worktree' } })
    }
    expect(existsSync(repo)).toBe(true)
  })
})
