/**
 * MSESS-01/02: session identity is the handle, not the directory. Real Postgres in
 * a throwaway schema, driving the real /ws/agent handler. Gated on REMO_E2E_DB_URL.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test'
import { randomUUID } from 'node:crypto'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip
const SCHEMA = `msess_${process.pid}_${Date.now()}`

if (HAS_TEST_DB) {
  const u = new URL(process.env.REMO_E2E_DB_URL!)
  u.searchParams.set('search_path', SCHEMA)
  process.env.DATABASE_URL = u.toString()
}

const DIR = 'C:/GitHub/app'
const GIT = {
  is_git_repo: true, is_worktree: false, worktree_parent_path: null,
  git_remote: 'https://github.com/acme/app.git', git_origin_github: { owner: 'acme', repo: 'app' },
}

describe('sameDir', () => {
  test.each([
    ['C:/GitHub/App', 'c:\\GitHub\\app\\', true],
    ['//host/Share/app', '\\\\HOST\\share\\app', true],
    ['/srv/app', '/srv/app/', true],
    ['/srv/App', '/srv/app', false],
    ['C:/a', 'D:/a', false],
  ])('%s vs %s', async (a, b, same) => {
    const { sameDir } = await import('../src/db/session-handle-dal.ts')
    expect(sameDir(a, b)).toBe(same)
  })
})

maybe('session handle identity (real Postgres, isolated schema)', () => {
  let admin: any
  let sql: any
  let dal: typeof import('../src/db/dal.ts')
  let agent: typeof import('../src/ws/agent.ts')
  let registry: typeof import('../src/ws/registry.ts')
  let userId: string
  const apiKey = 'remo_test_key'
  const sockets: any[] = []

  beforeAll(async () => {
    const postgres = (await import('postgres')).default
    admin = postgres(process.env.REMO_E2E_DB_URL!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`)
    ;({ sql } = await import('../src/db/postgres.ts'))
    const { runMigrations } = await import('../src/db/migrate.ts')
    await runMigrations()
    dal = await import('../src/db/dal.ts')
    agent = await import('../src/ws/agent.ts')
    registry = await import('../src/ws/registry.ts')
    expect((await sql`SELECT current_schema() AS s`)[0].s).toBe(SCHEMA)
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
    const { hashToken } = await import('../src/lib/crypto.ts')
    userId = (await sql`INSERT INTO users (email, password_hash) VALUES ('u@example.com', 'x') RETURNING id`)[0].id
    await sql`INSERT INTO api_keys (user_id, name, key_hash) VALUES (${userId}, 'k', ${await hashToken(apiKey)})`
  })

  afterEach(() => {
    for (const ws of sockets.splice(0)) {
      clearInterval(ws.data.heartbeatTimer)
      if (ws.data.sessionId) registry.unregisterChannel(ws.data.sessionId)
    }
  })

  const mkExtra = async (dir = DIR, repoKey: string | null = null) => {
    const handle = randomUUID()
    const id = (await sql`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, repo_key, session_handle, concurrent_writes_acknowledged)
      VALUES (${userId}, 'extra', ${dir}, 'pending', ${repoKey}, ${handle}, true) RETURNING id`)[0].id as string
    return { id, handle }
  }

  const connect = async (extra: Record<string, unknown> = {}) => {
    const ws: any = {
      data: { authenticated: false, messageCount: 0, windowStart: Date.now() },
      sent: [] as any[], closed: null as null | { code: number; reason: string },
      send(s: string) { this.sent.push(JSON.parse(s)) },
      close(code: number, reason: string) { this.closed = { code, reason } },
    }
    sockets.push(ws)
    await agent.handleAgentMessage(ws, JSON.stringify({
      type: 'auth', api_key: apiKey, project_dir: DIR, hostname: 'host-1', ...extra,
    }))
    return ws
  }
  const liveRows = () => sql`SELECT id, session_handle, token_hash, project_dir FROM sessions WHERE deleted_at IS NULL ORDER BY created_at`

  test('one primary per directory and repo; an auth with no handle converges on one row', async () => {
    const names = (await sql`SELECT indexname FROM pg_indexes WHERE schemaname = ${SCHEMA} AND tablename = 'sessions'`).map((r: any) => r.indexname)
    for (const n of [
      'idx_sessions_user_project_primary', 'idx_sessions_user_repo_key_primary',
      'idx_sessions_user_handle_unique', 'idx_sessions_orchestrator_unique',
    ]) expect(names).toContain(n)
    for (const n of ['idx_sessions_user_project_unique', 'idx_sessions_user_repo_key']) expect(names).not.toContain(n)

    const legacy = await Promise.all(Array.from({ length: 5 }, (_, i) => dal.findOrCreateAgentSession(userId, '/plain', `t${i}`)))
    expect(new Set(legacy.map((r) => r.id)).size).toBe(1)
    const keyed = await Promise.all(Array.from({ length: 5 }, (_, i) => dal.findOrCreateAgentSessionV2(userId, DIR, `k${i}`, 'claude', GIT)))
    expect(new Set(keyed.map((r) => r.id)).size).toBe(1)
  })

  test('simultaneous first connects to a new repo never fail on the directory index', async () => {
    for (let round = 0; round < 60; round++) {
      const git = { ...GIT, git_origin_github: { owner: 'acme', repo: `race${round}` } }
      const rows = await Promise.all(Array.from({ length: 5 }, (_, i) => dal.findOrCreateAgentSessionV2(userId, `C:/GitHub/race${round}`, `t${i}`, 'claude', git)))
      expect(new Set(rows.map((r) => r.id)).size).toBe(1)
    }
  })

  describe('one repo on two hosts', () => {
    const scan = (dir: string, host: string) => dal.findOrCreateAgentSessionV2(userId, dir, null, 'claude', GIT, host)
    const legacyAt = async (dir: string) =>
      (await sql`INSERT INTO sessions (user_id, name, project_dir, token_hash) VALUES (${userId}, 'legacy', ${dir}, 't') RETURNING id`)[0].id

    test('a scan does not move a session that belongs to another host', async () => {
      const row = await dal.findOrCreateAgentSessionV2(userId, DIR, 't', 'claude', GIT, 'desk')
      await sql`UPDATE sessions SET hostname = 'desk' WHERE id = ${row.id}`
      expect((await scan('/data/work/acme/app', 'slot')).project_dir).toBe(DIR)
      expect((await scan(DIR, 'desk')).id).toBe(row.id)
    })

    test('a scan leaves the row where it is when another session holds the directory', async () => {
      const row = await scan('/data/work/acme/app', 'desk')
      const legacy = await legacyAt(DIR)
      const again = await scan(DIR, 'desk')
      expect([again.id, again.project_dir]).toEqual([row.id, '/data/work/acme/app'])
      expect((await liveRows()).map((r: any) => r.id).sort()).toEqual([row.id, legacy].sort())
    })

    test('a connecting runner takes the directory over from the legacy row', async () => {
      const row = await scan('/data/work/acme/app', 'slot')
      const legacy = await legacyAt(DIR)
      const bound = await dal.findOrCreateAgentSessionV2(userId, DIR, 'tok', 'claude', GIT, 'desk')
      expect([bound.id, bound.project_dir]).toEqual([row.id, DIR])
      expect((await sql`SELECT superseded_by FROM sessions WHERE id = ${legacy}`)[0].superseded_by).toBe(row.id)
    })
  })

  describe('additional sessions', () => {
    test('same-directory rows coexist, while the primary stays unique per directory and per repo', async () => {
      const primary = await dal.findOrCreateAgentSessionV2(userId, DIR, 't', 'claude', GIT)
      const a = await mkExtra(DIR, primary.repo_key)
      const b = await mkExtra(DIR, primary.repo_key)
      expect(await liveRows()).toHaveLength(3)
      const again = await Promise.all(Array.from({ length: 5 }, (_, i) => dal.findOrCreateAgentSessionV2(userId, DIR, `r${i}`, 'claude', GIT)))
      expect(again.every((r) => r.id === primary.id)).toBe(true)
      await expect((async () => await sql`INSERT INTO sessions (user_id, name, project_dir, token_hash) VALUES (${userId}, 'x', ${DIR}, 't')`)()).rejects.toThrow(/idx_sessions_user_project_primary/)
      await expect((async () => await sql`INSERT INTO sessions (user_id, name, project_dir, token_hash, session_handle, concurrent_writes_acknowledged) VALUES (${userId}, 'x', ${DIR}, 't', ${a.handle}, true)`)()).rejects.toThrow(/idx_sessions_user_handle_unique/)
      expect(b.id).not.toBe(a.id)
    })

    test('each socket binds to the row its handle names; a socket without one gets the primary', async () => {
      const a = await mkExtra()
      const b = await mkExtra()
      const wa = await connect({ session_handle: a.handle, git: GIT })
      const wb = await connect({ session_handle: b.handle, project_dir: 'c:\\GitHub\\app\\' })
      const wp = await connect({ git: GIT })
      expect(wa.sent[0]).toMatchObject({ type: 'auth_ok', session_id: a.id })
      expect(wb.sent[0]).toMatchObject({ type: 'auth_ok', session_id: b.id })
      const primaryId = wp.sent[0].session_id
      expect([a.id, b.id]).not.toContain(primaryId)
      for (const [id, ws] of [[a.id, wa], [b.id, wb], [primaryId, wp]] as const) {
        expect(registry.getChannel(id)?.ws).toBe(ws)
      }
      const rows = await liveRows()
      expect(rows).toHaveLength(3)
      expect(new Set(rows.map((r: any) => r.token_hash)).size).toBe(3)
      expect(rows.every((r: any) => r.project_dir === DIR)).toBe(true)
    })

    test('a bad handle is refused and never touches the primary', async () => {
      const wp = await connect()
      const primaryId = wp.sent[0].session_id
      const before = await liveRows()
      const closed = await mkExtra()
      await sql`UPDATE sessions SET deleted_at = now() WHERE id = ${closed.id}`
      const elsewhere = await mkExtra('C:/GitHub/other')
      const other = (await sql`INSERT INTO users (email, password_hash) VALUES ('o@example.com', 'x') RETURNING id`)[0].id
      const foreign = randomUUID()
      await sql`INSERT INTO sessions (user_id, name, project_dir, token_hash, session_handle, concurrent_writes_acknowledged) VALUES (${other}, 'f', ${DIR}, 't', ${foreign}, true)`

      for (const [handle, reason] of [
        [randomUUID(), 'unknown_session_handle'],
        [foreign, 'unknown_session_handle'],
        [closed.handle, 'session_disconnected'],
        [elsewhere.handle, 'session_handle_dir_mismatch'],
      ] as const) {
        const ws = await connect({ session_handle: handle })
        expect(ws.closed).toEqual({ code: 4002, reason })
        expect(ws.sent).toEqual([{ type: 'auth_error', error: reason, reason }])
        expect(ws.data.authenticated).toBe(false)
      }
      expect((await liveRows()).find((r: any) => r.id === primaryId)).toEqual(before[0])
      expect(registry.getChannel(primaryId)?.ws).toBe(wp)
    })

    test('disconnecting an extra session does not lock out the primary', async () => {
      const a = await mkExtra()
      await dal.deleteSession(a.id, userId)
      expect(await dal.recentlyDisconnectedForProjectDir(userId, DIR)).toBeNull()
      expect((await connect()).sent[0].type).toBe('auth_ok')
    })

    test('lookups by directory or repo return the primary, even when an extra session is more recent', async () => {
      const primary = await dal.findOrCreateAgentSessionV2(userId, DIR, 't', 'claude', GIT)
      const a = await mkExtra(DIR, primary.repo_key)
      await sql`UPDATE sessions SET last_activity = now() + interval '1 hour', dangerously_skip_permissions = true WHERE id = ${a.id}`
      await sql`UPDATE sessions SET dangerously_skip_permissions = false WHERE id = ${primary.id}`
      const { findAskSession } = await import('../src/ask/dispatch.ts')
      expect((await dal.findSessionByProjectDir(userId, DIR))?.id).toBe(primary.id)
      expect(await dal.listSessionIdsForRepoKey(userId, primary.repo_key)).toEqual([primary.id])
      expect((await findAskSession(userId, DIR))?.id).toBe(primary.id)
      expect(await dal.getSessionSkipPermissionsByRepo(userId, DIR)).toBe(false)
    })
  })
})
