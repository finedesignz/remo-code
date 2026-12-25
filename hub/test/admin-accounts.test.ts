/**
 * TENANT-04: the operator adds and disables accounts. Real Postgres in a throwaway schema; skips without
 * REMO_E2E_DB_URL. The routes are mounted behind requireAdmin() as in hub/src/index.ts.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'bun:test'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip
const SCHEMA = `ttl_accounts_${process.pid}_${Date.now()}`

if (HAS_TEST_DB) {
  const u = new URL(process.env.REMO_E2E_DB_URL!)
  u.searchParams.set('search_path', `${SCHEMA},public`)
  process.env.DATABASE_URL = u.toString()
}

maybe('admin accounts (real Postgres, isolated schema)', () => {
  let admin: any
  let sql: any
  let app: any
  let link: typeof import('../src/db/titanium-link-dal.ts').linkTitaniumLogin
  let dal: typeof import('../src/db/dal.ts')
  let registry: typeof import('../src/ws/registry.ts')
  let operator: string

  beforeAll(async () => {
    const postgres = (await import('postgres')).default
    admin = postgres(process.env.REMO_E2E_DB_URL!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`)
    ;({ sql } = await import('../src/db/postgres.ts'))
    const { runMigrations } = await import('../src/db/migrate.ts')
    await runMigrations()
    ;({ linkTitaniumLogin: link } = await import('../src/db/titanium-link-dal.ts'))
    dal = await import('../src/db/dal.ts')
    registry = await import('../src/ws/registry.ts')
    const { Hono } = await import('hono')
    const { requireAdmin } = await import('../src/auth/require-admin.ts')
    const { adminRouter } = await import('../src/api/admin.ts')
    app = new Hono()
    app.use('*', async (c: any, next: any) => {
      c.set('userId', operator)
      c.set('userRole', c.req.header('x-role') ?? 'admin')
      await next()
    })
    app.use('/api/admin/*', requireAdmin())
    app.route('/api/admin', adminRouter)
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
    operator = (await sql`INSERT INTO users (email, role) VALUES ('op@example.com', 'admin') RETURNING id`)[0].id
  })

  const call = async (method: string, path: string, body?: unknown, role?: string) => {
    const res = await app.request(`/api/admin${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(role ? { 'x-role': role } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: res.status, body: await res.json() as any }
  }
  const add = (email: string) => call('POST', '/users', { email })

  test('an added account is linked by its first sign-in; the email is added only once', async () => {
    const added = await add(' New@Example.com ')
    expect(added).toMatchObject({ status: 201, body: { user: { email: 'new@example.com', role: 'user', disabled_at: null } } })
    expect(await add('NEW@example.com')).toMatchObject({ status: 409, body: { error: 'account_exists' } })
    expect(await add('nope')).toMatchObject({ status: 400 })
    expect(await link({ email: 'new@example.com', accountId: 'acc-1' }))
      .toEqual({ ok: true, userId: added.body.user.id, linked: 'email_attached' })
    expect((await call('GET', '/users')).body.users.map((u: any) => u.email)).toEqual(['op@example.com', 'new@example.com'])
  })

  test('disabling refuses sign-in, ends sessions and keys, closes open sockets, and enable undoes only the first', async () => {
    const id = (await add('u@example.com')).body.user.id
    await link({ email: 'u@example.com', accountId: 'acc-u' })
    await sql`UPDATE users SET telegram_chat_id = 42 WHERE id = ${id}`
    await sql`INSERT INTO api_keys (user_id, key_hash, name, purpose) VALUES (${id}, 'hash-u', 'k', 'host')`
    const live = await dal.createAuthSession({ userId: id, ttlSeconds: 60 })
    const closed: string[] = []
    const socket = (kind: string) => ({ close: (code: number) => closed.push(`${kind}:${code}`), send() {} }) as any
    const supervisors = await import('../src/ws/supervisor-registry.ts')
    const entry = registry.registerClient(id, socket('browser'))
    registry.registerChannel('s-u', id, socket('agent'))
    supervisors.registerSupervisor({ ws: socket('supervisor'), supervisorId: 'sup-u', userId: id, apiKeyId: 'key-u', roots: [] })

    const off = await call('POST', `/users/${id}/disable`)
    registry.unregisterClient(entry)
    registry.unregisterChannel('s-u')
    supervisors.unregisterSupervisor('sup-u')
    expect(off).toMatchObject({ status: 200, body: { revoked_api_keys: 1 } })
    expect(off.body.user.disabled_at).not.toBeNull()
    expect(closed.sort()).toEqual(['agent:4003', 'browser:4003', 'supervisor:4003'])
    expect(await dal.getAuthSessionByToken(live.token)).toBeNull()
    expect(await dal.verifyApiKey('hash-u')).toBeNull()
    expect((await sql`SELECT telegram_chat_id FROM users WHERE id = ${id}`)[0].telegram_chat_id).toBeNull()
    for (const identity of [{ email: 'u@example.com', accountId: 'acc-u' }, { email: 'u@example.com' }]) {
      expect(await link(identity)).toEqual({ ok: false, reason: 'account_disabled' })
    }
    // A session minted by a login that raced the disable is dead too.
    const late = await dal.createAuthSession({ userId: id, ttlSeconds: 60 })
    expect(await dal.getAuthSessionByToken(late.token)).toBeNull()

    expect((await call('POST', `/users/${id}/enable`)).body.user.disabled_at).toBeNull()
    expect(await link({ email: 'u@example.com', accountId: 'acc-u' })).toMatchObject({ ok: true })
    expect(await dal.getAuthSessionByToken(late.token)).not.toBeNull()
    expect(await dal.verifyApiKey('hash-u')).toBeNull()
  })

  test('a non-admin is refused, and the operator cannot disable themselves', async () => {
    for (const [method, path] of [['GET', '/users'], ['POST', '/users'], ['POST', `/users/${operator}/disable`]]) {
      expect((await call(method!, path!, method === 'POST' ? { email: 'x@example.com' } : undefined, 'user')).status).toBe(403)
    }
    expect(await call('POST', `/users/${operator}/disable`)).toMatchObject({ status: 409, body: { error: 'cannot_disable_self' } })
    for (const id of ['nope', '00000000-0000-0000-0000-000000000000']) {
      expect((await call('POST', `/users/${id}/disable`)).status).toBe(404)
    }
    expect((await sql`SELECT count(*)::int AS n FROM users`)[0].n).toBe(1)
  })
})
