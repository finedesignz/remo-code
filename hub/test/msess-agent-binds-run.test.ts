/**
 * MSESS-05: a run reserved for a directory that has no session yet carries no
 * session id. The primary session's auth on /ws/agent ties the two together.
 * Real Postgres, gated on REMO_E2E_DB_URL.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'
if (process.env.REMO_E2E_DB_URL) process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL

import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import { randomUUID } from 'node:crypto'

const maybe = process.env.REMO_E2E_DB_URL ? describe : describe.skip

maybe('agent auth binds the open run to its session', () => {
  const userId = randomUUID()
  const supervisorId = `sup-${userId}`
  const apiKey = `remo_${randomUUID()}`
  const sockets: any[] = []
  let sql: any
  let handleAgentMessage: (ws: any, raw: string) => Promise<unknown>

  const openRun = async (repoPath: string): Promise<string> => {
    const [r] = await sql`
      INSERT INTO session_runs (user_id, supervisor_id, repo_path)
      VALUES (${userId}, ${supervisorId}, ${repoPath}) RETURNING id`
    return r.id
  }
  const auth = async (projectDir: string, sessionHandle?: string): Promise<string> => {
    const ws = {
      data: { authenticated: false, role: 'agent', sessionId: null, supervisorId: null, userId: null,
        apiKeyId: null, authTimer: null, heartbeatTimer: null, messageCount: 0, windowStart: Date.now() } as any,
      send() {},
      close() {},
    }
    sockets.push(ws)
    await handleAgentMessage(ws, JSON.stringify({
      type: 'auth', api_key: apiKey, project_dir: projectDir, hostname: 'testhost',
      ...(sessionHandle ? { session_handle: sessionHandle } : {}),
    }))
    expect(ws.data.authenticated).toBe(true)
    return ws.data.sessionId
  }
  const sessionOf = async (runId: string): Promise<string | null> =>
    (await sql`SELECT session_id FROM session_runs WHERE id = ${runId}`)[0].session_id

  beforeAll(async () => {
    const { runMigrations } = await import('../src/db/migrate.ts')
    await runMigrations()
    sql = (await import('../src/db/postgres.ts')).sql
    handleAgentMessage = (await import('../src/ws/agent.ts')).handleAgentMessage
    const { hashToken } = await import('../src/lib/crypto.ts')
    await sql`INSERT INTO users (id, email, password_hash, role) VALUES (${userId}, ${userId + '@test.local'}, 'x', 'user')`
    await sql`INSERT INTO api_keys (id, user_id, key_hash, name, purpose)
              VALUES (${`k-${userId}`}, ${userId}, ${await hashToken(apiKey)}, 'bind', 'host')`
    await sql`INSERT INTO supervisors (id, user_id, api_key_id, hostname, roots, concurrency_budget)
              VALUES (${supervisorId}, ${userId}, ${`k-${userId}`}, 'testhost', ARRAY[]::text[], 50)`
  })
  afterAll(async () => {
    for (const ws of sockets) if (ws.data.heartbeatTimer) clearInterval(ws.data.heartbeatTimer)
    await sql`DELETE FROM users WHERE id = ${userId}`
    await sql.end({ timeout: 5 })
  })

  test('a socket without a handle binds the unbound run for its directory', async () => {
    const run = await openRun('C:\\Work\\Bind')
    const sessionId = await auth('C:/Work/Bind')
    expect(await sessionOf(run)).toBe(sessionId)
  })

  test("an extra session's socket leaves unbound runs alone", async () => {
    const primary = await auth('/work/extra')
    const handle = randomUUID()
    await sql`INSERT INTO sessions (user_id, name, token_hash, project_dir, session_handle, concurrent_writes_acknowledged)
              VALUES (${userId}, 'extra', ${randomUUID()}, '/work/extra', ${handle}, true)`
    const run = await openRun('/work/extra')
    expect(await auth('/work/extra', handle)).not.toBe(primary)
    expect(await sessionOf(run)).toBeNull()
  })
})
