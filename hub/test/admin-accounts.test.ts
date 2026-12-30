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
  let hashToken: (raw: string) => Promise<string>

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
    ;({ hashToken } = await import('../src/lib/crypto.ts'))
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

    // A socket a reconnect replaced is in no registry, only in the agent-socket list.
    const stale = socket('replaced')
    registry.trackAgentSocket(stale, id)

    const off = await call('POST', `/users/${id}/disable`)
    registry.untrackAgentSocket(stale)
    registry.unregisterClient(entry)
    registry.unregisterChannel('s-u')
    supervisors.unregisterSupervisor('sup-u')
    expect(off).toMatchObject({ status: 200, body: { revoked_api_keys: 1 } })
    expect(off.body.user.disabled_at).not.toBeNull()
    expect(closed.sort()).toEqual(['agent:4003', 'browser:4003', 'replaced:4003', 'supervisor:4003'])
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
    expect(await dal.getAuthSessionByToken(late.token)).toBeNull()
    expect(await dal.verifyApiKey('hash-u')).toBeNull()
  })

  test('a key minted while disabled never works, and a disabled admin is not the operator', async () => {
    const id = (await add('a2@example.com')).body.user.id
    await sql`UPDATE users SET role = 'admin' WHERE id = ${id}`
    const { isHubOperator } = await import('../src/auth/ownership.ts')
    const { verifyApiKeyForExt } = await import('../src/db/ask-dal.ts')
    const { verifyApiKeyWithCapability } = await import('../src/db/supervisor-dal.ts')
    const usable = async () => [
      !!(await dal.verifyApiKey('hash-late')),
      !!(await dal.verifyApiKeyFull('hash-late')),
      !!(await verifyApiKeyForExt('hash-late')),
      (await verifyApiKeyWithCapability('hash-late', 'supervisor')).ok,
    ]
    expect(await isHubOperator(id)).toBe(true)
    await call('POST', `/users/${id}/disable`)
    expect(await isHubOperator(id)).toBe(false)
    await sql`INSERT INTO api_keys (user_id, key_hash, name, purpose) VALUES (${id}, 'hash-late', 'k', 'host')`
    expect(await usable()).toEqual([false, false, false, false])
    await call('POST', `/users/${id}/enable`)
    expect(await usable()).toEqual([false, false, false, false])
  })

  test('a supervisor that signed in before the disable cannot register afterwards', async () => {
    const id = (await add('s@example.com')).body.user.id
    await sql`INSERT INTO api_keys (user_id, key_hash, name, purpose) VALUES (${id}, ${await hashToken('raw-s')}, 'k', 'host')`
    const { handleAgentMessage, createAgentWsData } = await import('../src/ws/agent.ts')
    const closed: number[] = []
    const sent: string[] = []
    const ws = { data: createAgentWsData(), send: (m: string) => sent.push(m), close: (code: number) => closed.push(code) } as any
    await handleAgentMessage(ws, JSON.stringify({ type: 'auth', role: 'supervisor', api_key: 'raw-s' }))
    expect(sent.join()).toContain('auth_ok')
    await call('POST', `/users/${id}/disable`)
    await handleAgentMessage(ws, JSON.stringify({ type: 'supervisor.hello', hostname: 'h', version: '1', os: 'linux', roots: [] }))
    clearInterval(ws.data.heartbeatTimer)
    expect(closed).toContain(4003)
    expect(sent.join()).not.toContain('hello_ack')
    expect(sent.join()).not.toContain('session.start')
    ;(await import('../src/ws/supervisor-registry.ts')).unregisterSupervisor(ws.data.supervisorId)
  })

  test('signing in puts an agent socket on the disable list, also once a reconnect replaced it', async () => {
    const id = (await add('r@example.com')).body.user.id
    await sql`INSERT INTO api_keys (user_id, key_hash, name, purpose) VALUES (${id}, ${await hashToken('raw-r')}, 'k', 'host')`
    const { handleAgentMessage, createAgentWsData } = await import('../src/ws/agent.ts')
    const closed: string[] = []
    const socket = (name: string) =>
      ({ data: createAgentWsData(), send() {}, close: (code: number) => closed.push(`${name}:${code}`) }) as any
    const first = socket('first')
    const second = socket('second')
    const auth = JSON.stringify({ type: 'auth', api_key: 'raw-r', project_dir: '/tmp/r', hostname: 'h' })
    await handleAgentMessage(first, auth)
    await handleAgentMessage(second, auth)
    closed.length = 0
    await call('POST', `/users/${id}/disable`)
    for (const ws of [first, second]) {
      clearInterval(ws.data.heartbeatTimer)
      registry.untrackAgentSocket(ws)
    }
    registry.unregisterChannel(second.data.sessionId)
    expect(closed).toContain('first:4003')
    expect(closed).toContain('second:4003')
  })

  test('a disabled account takes no webhook or report intake and gets no notifications', async () => {
    const id = (await add('i@example.com')).body.user.id
    const [session] = await sql`INSERT INTO sessions (user_id, name, token_hash) VALUES (${id}, 's', ${'tok-' + id}) RETURNING id`
    const errors = await import('../src/db/error-capture-dal.ts')
    const feedback = await import('../src/db/feedback-dal.ts')
    const dal = await import('../src/db/dal.ts')
    const revanote = await import('../src/db/revanote-dal.ts')
    const project = await errors.ensureSupervisorProject(id, 'intake-host', session.id)
    const token = 'fb_intake_' + id
    const tokenHash = (await import('node:crypto')).createHash('sha256').update(token).digest('hex')
    await sql`INSERT INTO feedback_keys (token_hash, session_id, user_id, label) VALUES (${tokenHash}, ${session.id}, ${id}, 'l')`
    await dal.rotateUserCoolifyWebhookSecret(id)
    await revanote.rotateUserRevanoteWebhookSecret(id)
    const intake = async () => [
      !!(await errors.getErrorProjectBySentryKey(project.sentry_key)),
      !!(await feedback.resolveFeedbackKey(token)),
      !!(await dal.getUserCoolifyWebhookSecret(id)),
      !!(await dal.getUserCoolifyWebhookConfig(id)).secret,
      !!(await revanote.getUserRevanoteWebhookSecret(id)),
    ]
    const notified = async () => {
      const { fanOutNotify } = await import('../src/orchestrator/notify.ts')
      const sent: string[] = []
      await fanOutNotify(
        { userId: id, sessionId: session.id, event: 'blocked', level: 'blocking', detail: 'd', channels: ['email', 'inapp'] } as any,
        {
          getUserById: dal.getUserById as any,
          sendTelegram: async () => { sent.push('telegram') },
          broadcastToUser: () => { sent.push('inapp') },
          sendEmail: async () => { sent.push('email'); return true },
        } as any,
      )
      return sent.length > 0
    }
    expect(await intake()).toEqual([true, true, true, true, true])
    expect(await notified()).toBe(true)
    const { notifyThrottled } = await import('../src/error-capture/notify.ts')
    const { REAL_NOTIFY_DEPS } = await import('../src/heal/notify.ts')
    const { REAL_OWNER_EMAIL_DEPS } = await import('../src/heal/owner-email.ts')
    const alertsRecorded = async (key: string) => {
      await notifyThrottled('dedupe_hit', key, 3600, project)
      return (await sql`SELECT 1 FROM notifications_sent WHERE dedupe_key = ${key}`).length
    }
    const healAddresses = async () => [
      await REAL_NOTIFY_DEPS.resolveOwnerEmail(id),
      await REAL_OWNER_EMAIL_DEPS.resolveOwnerEmail(id),
    ]
    expect(await alertsRecorded('before-' + id)).toBe(1)
    expect(await healAddresses()).toEqual(['i@example.com', 'i@example.com'])
    await call('POST', `/users/${id}/disable`)
    expect(await intake()).toEqual([false, false, false, false, false])
    expect(await notified()).toBe(false)
    expect(await alertsRecorded('after-' + id)).toBe(0)
    expect(await healAddresses()).toEqual([null, null])
    // Handled, so the AAF receiver does not ask the sender to retry forever.
    const { REAL_DEPS } = await import('../src/corch/aaf-events.ts')
    expect(await REAL_DEPS.notifyFailed(id, 'work-item')).toBe(true)
    await call('POST', `/users/${id}/enable`)
    expect(await intake()).toEqual([true, true, true, true, true])
  })

  test('two admins disabling each other at once leaves one enabled', async () => {
    const other = (await add('a3@example.com')).body.user.id
    const { setAccountDisabled } = await import('../src/db/accounts-dal.ts')
    const results = await Promise.all([
      setAccountDisabled(other, true, operator),
      setAccountDisabled(operator, true, other),
    ])
    expect(results.filter((r) => r === 'actor_disabled')).toHaveLength(1)
    expect((await sql`SELECT count(*)::int AS n FROM users WHERE disabled_at IS NULL`)[0].n).toBe(1)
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
