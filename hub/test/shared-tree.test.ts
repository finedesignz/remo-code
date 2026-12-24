/**
 * MSESS-08: sessions that share one working tree. Real Postgres in a throwaway schema.
 * Gated on REMO_E2E_DB_URL, except the pure counting rules.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'bun:test'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip
const SCHEMA = `shared_tree_${process.pid}_${Date.now()}`

if (HAS_TEST_DB) {
  const u = new URL(process.env.REMO_E2E_DB_URL!)
  u.searchParams.set('search_path', SCHEMA)
  process.env.DATABASE_URL = u.toString()
}

const DIR = 'C:/GitHub/app'

describe('session lists', () => {
  test('count the other live sessions in the same directory on the same host', async () => {
    const { enrichSessionsForUser } = await import('../src/sessions/enrich.ts')
    const row = (id: string, over: object = {}) => ({
      id, status: 'online', project_dir: DIR, hostname: 'pc', session_handle: null as string | null, ...over,
    })
    const counts = (rows: ReturnType<typeof row>[]) =>
      Object.fromEntries(enrichSessionsForUser('u', rows).map((s) => [s.id, s.shares_tree_with]))

    expect(counts([
      row('primary'),
      row('extra', { session_handle: 'h1', project_dir: 'c:\\GitHub\\app\\' }),
      row('unknown-host', { session_handle: 'h2', hostname: null }),
      row('offline', { session_handle: 'h3', status: 'offline' }),
      row('other-host', { session_handle: 'h4', hostname: 'laptop' }),
      row('worktree', { session_handle: 'h5', project_dir: 'C:/GitHub/app-fix' }),
    ])).toEqual({ primary: 2, extra: 2, 'unknown-host': 3, offline: 3, 'other-host': 1, worktree: 0 })

    // Two primaries that spell one path differently predate handles: unchanged.
    expect(counts([row('a'), row('b', { project_dir: 'c:/github/app' })])).toEqual({ a: 0, b: 0 })
  })
})

maybe('shared working tree (real Postgres, isolated schema)', () => {
  let admin: any
  let sql: any
  let tree: typeof import('../src/sessions/shared-tree.ts')
  let userId: string
  let primaryId: string

  beforeAll(async () => {
    const postgres = (await import('postgres')).default
    admin = postgres(process.env.REMO_E2E_DB_URL!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`)
    ;({ sql } = await import('../src/db/postgres.ts'))
    const { runMigrations } = await import('../src/db/migrate.ts')
    await runMigrations()
    await runMigrations()
    // Kept in schema.sql until the second MSESS-01 deploy; they forbid a second row.
    await sql`DROP INDEX IF EXISTS idx_sessions_user_project_unique`
    await sql`DROP INDEX IF EXISTS idx_sessions_user_repo_key`
    tree = await import('../src/sessions/shared-tree.ts')
  }, 120_000)

  afterAll(async () => {
    try { await sql?.end() } catch {}
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
      await admin.end()
    }
  })

  beforeEach(async () => {
    await sql`DELETE FROM users`
    userId = (await sql`INSERT INTO users (email, password_hash) VALUES ('u@example.com', 'x') RETURNING id`)[0].id
    primaryId = (await sql`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, hostname, repo_key, status)
      VALUES (${userId}, 'app', ${DIR}, 't', 'pc', 'github://acme/app', 'online') RETURNING id`)[0].id
  })

  const add = async (over: Partial<Parameters<typeof tree.createAdditionalSession>[0]> = {}) => {
    const r = await tree.createAdditionalSession({ userId, baseSessionId: primaryId, name: 'app #2', acknowledgeSharedTree: true, ...over })
    if (!r.ok) throw new Error(r.reason)
    return r
  }
  const setStatus = (id: string, status: string) => sql`UPDATE sessions SET status = ${status} WHERE id = ${id}`
  const REFUSED = { ok: false, reason: 'shared_tree' } as const

  test('an occupied directory needs an acknowledgement, which is stored on the row', async () => {
    const input = { userId, baseSessionId: primaryId, name: 'app #2' }
    const refusal = { ok: false, reason: 'shared_tree_ack_required', projectDir: DIR, occupants: 1 } as const
    expect(await tree.createAdditionalSession(input)).toEqual(refusal)
    expect(await tree.createAdditionalSession({ ...input, acknowledgeSharedTree: false })).toEqual(refusal)
    expect(await sql`SELECT id FROM sessions`).toHaveLength(1)

    const r = await add()
    expect(r.sharesTree).toBe(true)
    const [row] = await sql`SELECT * FROM sessions WHERE id = ${r.sessionId}`
    expect(row).toMatchObject({
      project_dir: DIR, hostname: 'pc', repo_key: 'github://acme/app',
      session_handle: r.sessionHandle, concurrent_writes_acknowledged: true,
    })
  })

  test('a free worktree needs none, but parallel creates on it cannot both slip through', async () => {
    const projectDir = 'C:/GitHub/app-fix'
    const results = await Promise.all([1, 2, 3].map((n) =>
      tree.createAdditionalSession({ userId, baseSessionId: primaryId, name: `w${n}`, projectDir })))
    const created = results.filter((r) => r.ok)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ sharesTree: false })
    expect(results.filter((r) => !r.ok && r.reason === 'shared_tree_ack_required')).toHaveLength(2)
  })

  test('the database rejects an additional session that does not state whether it shares', async () => {
    await expect((async () => await sql`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, session_handle)
      VALUES (${userId}, 'x', 'C:/elsewhere', 't', gen_random_uuid())`)()).rejects.toThrow(/sessions_shared_tree_stated_check/)
  })

  test("another user's session is not a base", async () => {
    const other = (await sql`INSERT INTO users (email, password_hash) VALUES ('o@example.com', 'x') RETURNING id`)[0].id
    expect(await tree.createAdditionalSession({ userId: other, baseSessionId: primaryId, name: 'x', acknowledgeSharedTree: true }))
      .toEqual({ ok: false, reason: 'session_not_found' })
  })

  test('automation is refused on a sharer always, and on the primary while a sharer is live or starting', async () => {
    expect(await tree.checkSessionTree(userId, primaryId)).toEqual({ ok: true })
    const extra = await add()
    expect(await tree.checkSessionTree(userId, extra.sessionId)).toEqual(REFUSED)
    expect(await tree.checkSessionTree(userId, primaryId)).toEqual({ ok: true })

    await setStatus(extra.sessionId, 'thinking')
    expect(await tree.checkSessionTree(userId, primaryId)).toEqual(REFUSED)
    expect(await tree.checkDirectoryTree(userId, 'c:\\github\\app')).toEqual(REFUSED)

    await setStatus(extra.sessionId, 'offline')
    expect(await tree.checkDirectoryTree(userId, DIR)).toEqual({ ok: true })
    const key = (await sql`INSERT INTO api_keys (user_id, name, key_hash) VALUES (${userId}, 'k', 'h') RETURNING id`)[0].id
    const sup = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname) VALUES (${userId}, ${key}, 'pc') RETURNING id`)[0].id
    await sql`INSERT INTO session_runs (user_id, session_id, supervisor_id, repo_path) VALUES (${userId}, ${extra.sessionId}, ${sup}, ${DIR})`
    expect(await tree.checkSessionTree(userId, primaryId)).toEqual(REFUSED)
  })

  test('the check uses the machine a session runs or will run on, not the first one it had', async () => {
    const extra = await add()
    await setStatus(extra.sessionId, 'online')
    await sql`UPDATE sessions SET hostname = 'laptop' WHERE id = ${primaryId}`
    expect(await tree.checkSessionTree(userId, primaryId)).toEqual({ ok: true })
    expect(await tree.checkSessionTree(userId, primaryId, 'pc')).toEqual(REFUSED)

    const key = (await sql`INSERT INTO api_keys (user_id, name, key_hash) VALUES (${userId}, 'k', 'h') RETURNING id`)[0].id
    const sup = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname) VALUES (${userId}, ${key}, 'pc') RETURNING id`)[0].id
    await sql`INSERT INTO session_runs (user_id, session_id, supervisor_id, repo_path) VALUES (${userId}, ${primaryId}, ${sup}, ${DIR})`
    expect(await tree.checkSessionTree(userId, primaryId)).toEqual(REFUSED)
  })

  test('a start that names a repo identifier is refused while an additional session of it is live', async () => {
    const extra = await add()
    expect(await tree.checkDirectoryTree(userId, 'github://Acme/App')).toEqual({ ok: true })
    await setStatus(extra.sessionId, 'online')
    expect(await tree.checkDirectoryTree(userId, 'github://Acme/App')).toEqual(REFUSED)
    expect(await tree.checkDirectoryTree(userId, 'github://acme/other')).toEqual({ ok: true })
  })

  test('an additional session with a worktree to itself stays available to automation', async () => {
    const w = await add({ projectDir: 'C:/GitHub/app-fix', acknowledgeSharedTree: false })
    await setStatus(w.sessionId, 'online')
    expect(await tree.checkSessionTree(userId, w.sessionId)).toEqual({ ok: true })
    expect(await tree.checkSessionTree(userId, primaryId)).toEqual({ ok: true })
  })

  test('dispatch() skips the turn and a machine launch opens no run', async () => {
    const extra = await add()
    await setStatus(extra.sessionId, 'online')
    const { dispatch } = await import('../src/dispatch/pipeline.ts')
    let sent = 0
    const outcome = await dispatch(
      { userId, sessionId: primaryId, token: 't1', prompt: 'p' },
      { gates: [tree.sharedTreeGate], store: null, replay: async () => {}, isOnline: () => true, send: async () => { sent++ } },
    )
    expect(outcome).toEqual({ kind: 'skipped', reason: 'shared_tree' })
    expect(sent).toBe(0)

    const { launchSessionForUser } = await import('../src/telegram/launch.ts')
    expect(await launchSessionForUser({ userId, sessionId: primaryId, machine: true })).toEqual(REFUSED)
    // A person may still start it: refused here only because no supervisor is connected.
    expect(await launchSessionForUser({ userId, sessionId: primaryId })).toEqual({ ok: false, reason: 'no_online_supervisor' })
    expect(await sql`SELECT id FROM session_runs`).toHaveLength(0)
  })

  test('a failed check refuses', async () => {
    expect(await tree.checkSessionTree('not-a-uuid', primaryId)).toEqual({ ok: false, reason: 'shared_tree_check_failed' })
  })
})
