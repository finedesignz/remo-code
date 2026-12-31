/**
 * MSESS-10: Telegram, launches and transcript reads address one session, never "the repo".
 * Real Postgres in a throwaway schema. Gated on REMO_E2E_DB_URL.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip
const SCHEMA = `msess_addr_${process.pid}_${Date.now()}`

if (HAS_TEST_DB) {
  const u = new URL(process.env.REMO_E2E_DB_URL!)
  u.searchParams.set('search_path', SCHEMA)
  process.env.DATABASE_URL = u.toString()
}

const DIR = 'C:/GitHub/app'
const REPO = 'github://acme/app'

maybe('session addressing (real Postgres, isolated schema)', () => {
  let admin: any
  let sql: any
  let commands: typeof import('../src/telegram/commands.ts')
  let launch: typeof import('../src/telegram/launch.ts')
  let spawn: typeof import('../src/dispatch/spawn-on-error.ts')
  let registry: typeof import('../src/ws/supervisor-registry.ts')
  let read: typeof import('../src/ext/supervisor-read.ts')
  let app: Hono
  let userId: string
  let supervisorId: string
  let frames: any[]
  /** Answers a run_command; null = no reply. */
  let answer: (args: string[]) => unknown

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
    commands = await import('../src/telegram/commands.ts')
    launch = await import('../src/telegram/launch.ts')
    spawn = await import('../src/dispatch/spawn-on-error.ts')
    registry = await import('../src/ws/supervisor-registry.ts')
    read = await import('../src/ext/supervisor-read.ts')
    const { ext } = await import('../src/api/ext.ts')
    app = new Hono()
    app.use('*', async (c, next) => { c.set('userId' as never, userId as never); await next() })
    app.route('/ext', ext)
    expect((await sql`SELECT current_schema() AS s`)[0].s).toBe(SCHEMA)
  }, 120_000)

  afterAll(async () => {
    delete process.env.REMO_SPAWN_ON_ERROR
    try { await sql?.end() } catch {}
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
      await admin.end()
    }
  })

  beforeEach(async () => {
    if (supervisorId) registry.unregisterSupervisor(supervisorId)
    await sql`DELETE FROM users`
    userId = (await sql`INSERT INTO users (email, password_hash) VALUES ('u@example.com', 'x') RETURNING id`)[0].id
    const key = (await sql`INSERT INTO api_keys (user_id, name, key_hash) VALUES (${userId}, 'k', ${randomUUID()}) RETURNING id`)[0].id
    supervisorId = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname) VALUES (${userId}, ${key}, 'host-1') RETURNING id`)[0].id
    frames = []
    answer = () => null
    connectSupervisor(key, ['supervisor', 'agent', 'session_handle'])
  })

  const connectSupervisor = (apiKeyId: string, capabilities?: string[]) => {
    const ws: any = {
      close() {},
      send(raw: string) {
        const f = JSON.parse(raw)
        frames.push(f)
        if (f.type !== 'run_command') return
        const reply = answer(f.args)
        queueMicrotask(() => read.handleExtRunEvent(supervisorId, userId, {
          type: 'run_finished', run_id: f.run_id, exit_code: reply ? 0 : 1, snippet: JSON.stringify(reply),
        }))
      },
    }
    registry.registerSupervisor({ ws, supervisorId, userId, apiKeyId, roots: ['C:/GitHub'], hostname: 'host-1', capabilities })
  }
  const oldSupervisor = async () => {
    const [{ api_key_id }] = await sql`SELECT api_key_id FROM supervisors WHERE id = ${supervisorId}`
    connectSupervisor(api_key_id, undefined)
  }

  const mk = async (o: { dir?: string; repo?: string | null; handle?: string; name?: string; ageMin?: number } = {}) => {
    const repo = o.repo === undefined ? REPO : o.repo
    const [owner, name] = repo ? repo.replace('github://', '').split('/') : [null, null]
    return (await sql`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, hostname, repo_key, github_owner, github_repo, session_handle, concurrent_writes_acknowledged, last_activity)
      VALUES (${userId}, ${o.name ?? 'app'}, ${o.dir ?? DIR}, 'pending', 'host-1', ${repo}, ${owner}, ${name},
              ${o.handle ?? null}, ${o.handle ? true : null}, now() - make_interval(mins => ${o.ageMin ?? 0}))
      RETURNING id`)[0].id as string
  }
  const user = (): any => ({ id: userId, telegram_default_session_id: null })
  const pick = (arg: string) => commands.handleSession({ user: user(), arg })
  const bound = async () => (await sql`SELECT telegram_default_session_id AS d FROM users WHERE id = ${userId}`)[0].d

  test('one session on the repo: its name still binds it', async () => {
    const id = await mk()
    expect((await pick('App')).reply).toContain('Default session set')
    expect(await bound()).toBe(id)
  })

  test('the name /list shows addresses that session', async () => {
    await mk()
    const extra = await mk({ handle: randomUUID(), name: 'app #2' })
    expect((await pick('App #2')).reply).toContain('Default session set')
    expect(await bound()).toBe(extra)
  })

  test('two sessions on the repo: its name binds nothing and lists both', async () => {
    const primary = await mk()
    const extra = await mk({ handle: randomUUID(), name: 'hotfix' })
    const { reply } = await pick('app')
    expect(reply).toContain('Ambiguous')
    expect(reply).toContain(primary.slice(0, 8))
    expect(reply).toContain(`${extra.slice(0, 8)}  hotfix [app]`)
    expect(await bound()).toBeNull()

    await pick(extra.slice(0, 8))
    expect(await bound()).toBe(extra)
    await pick(primary)
    expect(await bound()).toBe(primary)
  })

  test('a sibling in another worktree, or beyond the 25 recent sessions, still makes the name ambiguous', async () => {
    await mk()
    const extra = await mk({ handle: randomUUID(), dir: 'C:/GitHub/app-hotfix', name: 'hotfix', ageMin: 999 })
    for (let i = 0; i < 26; i++) await mk({ dir: `C:/GitHub/other-${i}`, repo: `github://acme/other-${i}`, ageMin: i })
    expect((await pick('app')).reply).toContain(extra.slice(0, 8))
    expect(await bound()).toBeNull()
  })

  test('a session handle binds its session', async () => {
    const handle = randomUUID()
    await mk()
    const extra = await mk({ handle })
    await pick(handle)
    expect(await bound()).toBe(extra)
  })

  test('/list gives every session on the repo its own, distinguishable button', async () => {
    const primary = await mk()
    const a = await mk({ handle: randomUUID(), name: 'a very long session name that gets cut' })
    const b = await mk({ handle: randomUUID(), name: 'app' })
    const { keyboard } = await commands.handleListPicker({ user: { ...user(), telegram_default_session_id: a } })
    const buttons = Object.fromEntries(keyboard!.flat().map((k) => [k.callback_data, k.text]))
    expect(buttons[`s:${primary}`]).toBe('app')
    expect(buttons[`s:${a}`]).toStartWith('✓ a very')
    expect(buttons[`s:${a}`]).toEndWith(` · ${a.slice(0, 8)}`)
    expect(buttons[`s:${a}`]!.length).toBeLessThanOrEqual(28)
    expect(buttons[`s:${b}`]).toBe(`app · ${b.slice(0, 8)}`)
  })

  test('linking a chat pre-warms a primary session, never an additional one', async () => {
    const primary = await mk({ ageMin: 60 })
    await mk({ handle: randomUUID() })
    await sql`UPDATE users SET orchestrator_enabled = false WHERE id = ${userId}`
    const launched: string[] = []
    await commands.prewarmAfterLink({
      userId, existingDefault: null,
      launchImpl: (async (a: any) => { launched.push(a.sessionId); return { ok: true } }) as any,
    })
    expect(launched).toEqual([primary])
  })

  test('launch names the additional session, and leaves the primary frame unchanged', async () => {
    const handle = randomUUID()
    const primary = await mk()
    const extra = await mk({ handle })
    expect((await launch.launchSessionForUser({ userId, sessionId: extra })).ok).toBe(true)
    expect(frames.at(-1)).toMatchObject({ type: 'session.start', repo_path: DIR, session_handle: handle })
    await sql`DELETE FROM session_runs`
    expect((await launch.launchSessionForUser({ userId, sessionId: primary })).ok).toBe(true)
    expect(frames.at(-1)).not.toHaveProperty('session_handle')
  })

  test('a supervisor without handle support is never asked to start an additional session', async () => {
    const extra = await mk({ handle: randomUUID() })
    await oldSupervisor()
    expect(await launch.launchSessionForUser({ userId, sessionId: extra })).toEqual({ ok: false, reason: 'session_handle_unsupported' })
    process.env.REMO_SPAWN_ON_ERROR = '1'
    expect(await spawn.ensureSessionOnline(userId, extra)).toBe(false)
    expect(frames).toEqual([])
    expect((await sql`SELECT count(*)::int AS n FROM session_runs`)[0].n).toBe(0)
  })

  const transcript = (id: string) => app.request(`/ext/sessions/${id}/transcript`)

  test('a transcript read names the conversation: own handle, or the sibling handles to skip', async () => {
    const [h1, h2] = [randomUUID(), randomUUID()]
    const primary = await mk()
    const extra = await mk({ handle: h1 })
    const gone = await mk({ handle: h2 })
    await sql`UPDATE sessions SET deleted_at = now() WHERE id = ${gone}`
    answer = (args) => ({ turns: [{ role: 'user', text: 'hi' }], truncated: false, ...(args[2] ? { session_handle: args[2] } : {}) })

    const own = await transcript(extra)
    expect(own.status).toBe(200)
    expect(await own.json()).toEqual({ session_id: extra, turns: [{ role: 'user', text: 'hi' }], truncated: false })
    expect(frames.at(-1).args).toEqual([DIR, '30', h1])

    expect((await transcript(primary)).status).toBe(200)
    expect(frames.at(-1).args.slice(0, 3)).toEqual([DIR, '30', ''])
    expect(frames.at(-1).args[3].split(',').sort()).toEqual([h1, h2].sort())
  })

  test('a reply that does not echo the handle is refused, not shown as this session', async () => {
    const extra = await mk({ handle: randomUUID() })
    answer = () => ({ turns: [{ role: 'user', text: 'from the primary' }], truncated: false })
    const res = await transcript(extra)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'session_handle_unsupported' })
  })

  test('a lone primary sends the arguments it always sent', async () => {
    const id = await mk()
    answer = () => ({ turns: [], truncated: false })
    await transcript(id)
    expect(frames.at(-1).args).toEqual([DIR, '30'])
  })
})
