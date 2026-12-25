/**
 * MSESS-09: rename a session, and start an additional session from the web. Real Postgres
 * in a throwaway schema. Gated on REMO_E2E_DB_URL.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip
const SCHEMA = `msess_name_${process.pid}_${Date.now()}`

if (HAS_TEST_DB) {
  const u = new URL(process.env.REMO_E2E_DB_URL!)
  u.searchParams.set('search_path', SCHEMA)
  process.env.DATABASE_URL = u.toString()
}

const DIR = 'C:/GitHub/app'

maybe('session names and web launch (real Postgres, isolated schema)', () => {
  let admin: any
  let sql: any
  let registry: typeof import('../src/ws/supervisor-registry.ts')
  let app: Hono
  let userId: string
  let hosts: Record<string, { supervisorId: string; frames: any[] }> = {}

  beforeAll(async () => {
    const postgres = (await import('postgres')).default
    admin = postgres(process.env.REMO_E2E_DB_URL!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`)
    ;({ sql } = await import('../src/db/postgres.ts'))
    const { runMigrations } = await import('../src/db/migrate.ts')
    await runMigrations()
    // Superseded by the primary-only pair; dropped from schema.sql in a later deploy.
    await sql`DROP INDEX IF EXISTS idx_sessions_user_project_unique`
    await sql`DROP INDEX IF EXISTS idx_sessions_user_repo_key`
    // This file inserts handled rows directly, without the shared-folder answer that check asks for.
    await sql`ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_shared_tree_stated_check`
    registry = await import('../src/ws/supervisor-registry.ts')
    const { sessions } = await import('../src/api/sessions.ts')
    app = new Hono()
    app.use('*', async (c, next) => { c.set('userId' as never, (c.req.header('x-user') ?? userId) as never); await next() })
    app.route('/sessions', sessions)
    expect((await sql`SELECT current_schema() AS s`)[0].s).toBe(SCHEMA)
  }, 120_000)

  afterAll(async () => {
    for (const h of Object.values(hosts)) registry?.unregisterSupervisor(h.supervisorId)
    try { await sql?.end() } catch {}
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
      await admin.end()
    }
  })

  const connectHost = async (hostname: string, capabilities: string[]) => {
    const key = (await sql`INSERT INTO api_keys (user_id, name, key_hash, purpose) VALUES (${userId}, ${hostname}, ${randomUUID()}, 'host') RETURNING id`)[0].id
    const supervisorId = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname) VALUES (${userId}, ${key}, ${hostname}) RETURNING id`)[0].id
    const frames: any[] = []
    const ws: any = { close() {}, send: (raw: string) => frames.push(JSON.parse(raw)) }
    registry.registerSupervisor({ ws, supervisorId, userId, apiKeyId: key, roots: ['C:/GitHub'], hostname, capabilities })
    hosts[hostname] = { supervisorId, frames }
  }

  beforeEach(async () => {
    for (const h of Object.values(hosts)) registry.unregisterSupervisor(h.supervisorId)
    hosts = {}
    await sql`DELETE FROM users`
    userId = (await sql`INSERT INTO users (email, password_hash) VALUES ('u@example.com', 'x') RETURNING id`)[0].id
  })

  const mk = async (o: { handle?: string; host?: string; dir?: string; status?: string } = {}) =>
    (await sql`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, hostname, repo_key, session_handle, status)
      VALUES (${userId}, 'app', ${o.dir ?? DIR}, 'pending', ${o.host ?? 'host-1'}, 'github://acme/app', ${o.handle ?? null}, ${o.status ?? 'offline'})
      RETURNING id`)[0].id as string

  const req = async (method: string, path: string, body: unknown = {}, headers: Record<string, string> = {}) => {
    const r = await app.request(path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
    return { status: r.status, body: await r.json() as any }
  }

  describe('PATCH /:id/name', () => {
    test('stores the cleaned name, marks it as chosen and leaves the sibling alone', async () => {
      const primary = await mk()
      const extra = await mk({ handle: randomUUID() })
      expect(await req('PATCH', `/sessions/${primary}/name`, { name: '  Release\n  work ' }))
        .toEqual({ status: 200, body: { id: primary, name: 'Release work' } })
      const list = await (await app.request('/sessions')).json() as any[]
      const byId = new Map(list.map((s) => [s.id, s]))
      expect(byId.get(primary)).toMatchObject({ name: 'Release work', name_is_custom: true, session_handle: null })
      expect(byId.get(extra)).toMatchObject({ name: 'app', name_is_custom: false })
      expect(byId.get(extra).session_handle).toBeString()
    })

    test.each([[''], ['  \n '], ['x'.repeat(101)], [7], [undefined]])('refuses %p', async (name) => {
      const id = await mk()
      expect((await req('PATCH', `/sessions/${id}/name`, { name })).status).toBe(400)
      expect((await sql`SELECT name FROM sessions WHERE id = ${id}`)[0].name).toBe('app')
    })

    test('drops control and direction-override characters', async () => {
      const id = await mk()
      expect(await req('PATCH', `/sessions/${id}/name`, { name: 'a\u0000b\u202E' }))
        .toEqual({ status: 200, body: { id, name: 'ab' } })
      expect((await req('PATCH', `/sessions/${id}/name`, { name: '\u200b\u200b' })).status).toBe(400)
    })

    test("another user's session is not found and keeps its name", async () => {
      const id = await mk()
      const other = (await sql`INSERT INTO users (email, password_hash) VALUES ('o@example.com', 'x') RETURNING id`)[0].id
      expect((await req('PATCH', `/sessions/${id}/name`, { name: 'mine' }, { 'x-user': other })).status).toBe(404)
      expect((await sql`SELECT name FROM sessions WHERE id = ${id}`)[0].name).toBe('app')
    })
  })

  describe('POST /:id/launch for an additional session', () => {
    test('starts that session, in its own directory, on its own machine', async () => {
      await connectHost('host-1', ['session_handle'])
      await connectHost('host-2', ['session_handle'])
      const handle = randomUUID()
      await mk({ host: 'host-2' })
      const id = await mk({ handle, host: 'host-2', dir: 'C:/GitHub/app-hotfix' })
      // The caller may spell the session's own directory the Windows way.
      const res = await req('POST', `/sessions/${id}/launch`, { local_path: 'c:\\GitHub\\app-hotfix' })
      expect(res.status).toBe(202)
      expect(hosts['host-1']!.frames).toEqual([])
      expect(hosts['host-2']!.frames).toHaveLength(1)
      expect(hosts['host-2']!.frames[0]).toMatchObject({
        type: 'session.start', run_id: res.body.run_id, repo_path: 'C:/GitHub/app-hotfix', session_handle: handle,
      })
      expect((await sql`SELECT session_id FROM session_runs WHERE id = ${res.body.run_id}`)[0].session_id).toBe(id)
    })

    test('a supervisor that predates handles is refused, not handed the primary session', async () => {
      await connectHost('host-1', [])
      const id = await mk({ handle: randomUUID() })
      expect(await req('POST', `/sessions/${id}/launch`)).toEqual({ status: 409, body: { error: 'session_handle_unsupported' } })
      expect(hosts['host-1']!.frames).toEqual([])
      expect((await sql`SELECT count(*)::int AS n FROM session_runs`)[0].n).toBe(0)
    })

    test('its machine being offline, another directory, and a running session are refused', async () => {
      await connectHost('host-1', ['session_handle'])
      const away = await mk({ handle: randomUUID(), host: 'host-2' })
      expect((await req('POST', `/sessions/${away}/launch`)).body.error).toBe('supervisor_offline')
      const here = await mk({ handle: randomUUID() })
      expect((await req('POST', `/sessions/${here}/launch`, { local_path: 'C:/GitHub/other' })).body.error).toBe('invalid_local_path')
      const busy = await mk({ handle: randomUUID(), status: 'thinking' })
      expect((await req('POST', `/sessions/${busy}/launch`)).body.error).toBe('already_online')
      expect(hosts['host-1']!.frames).toEqual([])
    })
  })
})
