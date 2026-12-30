// MSESS-11 (QC-01, QC-02): two sessions of one directory stay separate, and starting and stopping
// them leaves no open session_runs row behind. Real Postgres, the real routes and the real /ws/agent
// handler; only the sockets are faked. Skips only when REMO_E2E_DB_URL is unset.
//
// Not covered here: the supervisor half (two CLI processes on one path) ships with #583, and a
// first start on a path the hub has never seen gets its session id from #599.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

const CAP_ENV = ['REMO_SESSION_CAP_PER_REPO', 'REMO_SESSION_CAP_PER_USER'] as const

maybeDescribe('several sessions on one repo (MSESS-11)', () => {
  let h: Harness
  let app: Hono<any>
  let agent: typeof import('../../src/ws/agent.ts')
  let registry: typeof import('../../src/ws/registry.ts')
  let supervisors: typeof import('../../src/ws/supervisor-registry.ts')
  let shared: typeof import('../../src/sessions/shared-tree.ts')
  let apiKey: string
  let apiKeyId: string
  let supId: string
  let dir: string
  let repoKey: string
  let primaryId: string
  const sockets: any[] = []
  const saved = Object.fromEntries(CAP_ENV.map((k) => [k, process.env[k]]))

  const socket = (data: Record<string, unknown> = {}) => {
    const ws: any = {
      data: { authenticated: false, messageCount: 0, windowStart: Date.now(), ...data },
      sent: [] as any[], closed: null as null | { code: number; reason: string },
      send(s: string) { this.sent.push(JSON.parse(s)) },
      close(code: number, reason: string) { this.closed = { code, reason } },
    }
    sockets.push(ws)
    return ws
  }

  const call = async (method: string, path: string, body: object = {}) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as any }
  }
  const launch = (sessionId: string) => call('POST', `/api/sessions/${sessionId}/launch`)

  /** A supervisor socket that answers the branch listing and records every frame. */
  const connectSupervisor = () => {
    const ws = socket({ authenticated: true, role: 'supervisor', supervisorId: supId, userId: h.userId })
    const record = ws.send.bind(ws)
    ws.send = (raw: string) => {
      record(raw)
      const msg = JSON.parse(raw)
      if (msg.type === 'repo.list_branches') {
        queueMicrotask(() => supervisors.resolveRequest(supId, msg.req_id, {
          type: 'repo.op_result', ok: true, data: { branches: ['main'], current: 'main' },
        }))
      }
    }
    supervisors.registerSupervisor({
      ws, supervisorId: supId, userId: h.userId, apiKeyId, roots: ['/work'], hostname: 'pc', capabilities: ['session_handle'],
    })
    return ws
  }

  const addSession = async (projectDir = dir) => {
    const r = await shared.createAdditionalSession({
      userId: h.userId, baseSessionId: primaryId, projectDir, hostname: 'pc', acknowledgeSharedTree: true,
    })
    if (!r.ok) throw new Error(r.reason)
    return r
  }

  const connectAgent = async (handle?: string) => {
    const ws = socket()
    await agent.handleAgentMessage(ws, JSON.stringify({
      type: 'auth', api_key: apiKey, project_dir: dir, hostname: 'pc',
      git: { is_git_repo: true, is_worktree: false, worktree_parent_path: null, git_remote: null, git_origin_github: { owner: 'acme', repo: repoKey.split('/').pop() } },
      ...(handle ? { session_handle: handle } : {}),
    }))
    expect(ws.sent[0]).toMatchObject({ type: 'auth_ok' })
    return { ws, sessionId: ws.sent[0].session_id as string }
  }

  const openRuns = async () =>
    await h.sql<{ id: string; session_id: string | null }[]>`
      SELECT id, session_id FROM session_runs WHERE user_id = ${h.userId} AND ended_at IS NULL`

  const reserve = async (sessionId: string) => {
    const { reserveSessionSlot } = await import('../../src/sessions/budget.ts')
    const r = await reserveSessionSlot(h.userId, supId, { sessionId, repoPath: dir, branch: null, pulled: false, initialPrompt: null })
    if (!r.ok || !r.run) throw new Error('reservation refused')
    return r.run.id
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    h = await setupHarness()
    agent = await import('../../src/ws/agent.ts')
    registry = await import('../../src/ws/registry.ts')
    supervisors = await import('../../src/ws/supervisor-registry.ts')
    shared = await import('../../src/sessions/shared-tree.ts')
    const { sessions } = await import('../../src/api/sessions.ts')
    app = new Hono()
    app.use('*', async (c, next) => { c.set('userId', h.userId); await next() })
    app.route('/api/sessions', sessions)
  }, 120_000)

  afterAll(async () => {
    if (h) await teardownHarness(h)
  })

  beforeEach(async () => {
    const { hashToken } = await import('../../src/lib/crypto.ts')
    const tag = randomUUID().slice(0, 8)
    dir = `/work/msess-${tag}`
    repoKey = `github://acme/msess-${tag}`
    apiKey = `remo_msess_${tag}`
    await h.sql`DELETE FROM session_runs WHERE user_id = ${h.userId}`
    await h.sql`DELETE FROM sessions WHERE user_id = ${h.userId}`
    await h.sql`DELETE FROM supervisors WHERE user_id = ${h.userId}`
    await h.sql`DELETE FROM api_keys WHERE user_id = ${h.userId}`
    apiKeyId = (await h.sql`INSERT INTO api_keys (user_id, name, key_hash) VALUES (${h.userId}, 'k', ${await hashToken(apiKey)}) RETURNING id`)[0]!.id
    supId = (await h.sql`
      INSERT INTO supervisors (user_id, api_key_id, hostname, concurrency_budget) VALUES (${h.userId}, ${apiKeyId}, 'pc', 20) RETURNING id`)[0]!.id
    primaryId = (await h.sql`
      INSERT INTO sessions (user_id, name, project_dir, token_hash, hostname, repo_key, github_owner, github_repo)
      VALUES (${h.userId}, 'app', ${dir}, 't', 'pc', ${repoKey}, 'acme', ${`msess-${tag}`}) RETURNING id`)[0]!.id
  })

  afterEach(async () => {
    const { _resetIdleTeardownStateForTests } = await import('../../src/ws/idle-teardown.ts')
    _resetIdleTeardownStateForTests()
    supervisors.unregisterSupervisor(supId)
    for (const ws of sockets.splice(0)) {
      clearInterval(ws.data.heartbeatTimer)
      clearTimeout(ws.data.authTimer)
      if (ws.data.sessionId) registry.unregisterChannel(ws.data.sessionId)
    }
    for (const k of CAP_ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  test('the session list names the folder a worktree session was made from', async () => {
    const extra = await addSession(`${dir}-tree`)
    await h.sql`UPDATE sessions SET tree_base_dir = ${dir} WHERE id = ${extra.sessionId}`
    const { listSessionsForUserEnriched } = await import('../../src/sessions/enrich.ts')
    const rows = (await listSessionsForUserEnriched(h.userId)) as Array<{ id: string; tree_base_dir: string | null }>
    expect(rows.find((r) => r.id === extra.sessionId)?.tree_base_dir).toBe(dir)
    expect(rows.find((r) => r.id === primaryId)?.tree_base_dir).toBeNull()
  })

  test('a create repeated with the same request_id makes one session', async () => {
    connectSupervisor()
    const body = { mode: 'same_dir', acknowledge_shared_tree: true, request_id: randomUUID() }
    const create = () => call('POST', `/api/sessions/${primaryId}/additional`, body)
    const [a, b] = await Promise.all([create(), create()])
    const c = await create()
    expect(a.status).toBeLessThan(300)
    expect([b.body.session_id, c.body.session_id]).toEqual([a.body.session_id, a.body.session_id])
    expect((await h.sql`SELECT id FROM sessions WHERE user_id = ${h.userId}`).length).toBe(2)
  })

  test('QC-01: two sockets on one directory get two sessions, two runs and two histories', async () => {
    const extra = await addSession()
    const a = await connectAgent()
    const b = await connectAgent(extra.sessionHandle)
    expect([a.sessionId, b.sessionId]).toEqual([primaryId, extra.sessionId])
    const runs = [await reserve(a.sessionId), await reserve(b.sessionId)]
    expect((await openRuns()).map((r) => r.id).sort()).toEqual(runs.sort())

    for (const [s, content] of [[a, 'from the primary'], [b, 'from the second']] as const) {
      await agent.handleAgentMessage(s.ws, JSON.stringify({ type: 'assistant_message', session_id: s.sessionId, content }))
    }
    for (const [s, content] of [[a, 'from the primary'], [b, 'from the second']] as const) {
      const rows = await h.sql`SELECT content FROM messages WHERE session_id = ${s.sessionId} AND role = 'assistant'`
      expect(rows.map((r: any) => r.content)).toEqual([content])
    }
  })

  test('QC-01: the reapers take one session down and leave the other online with its run open', async () => {
    const { reapGhostSessions, _resetGhostReaperState } = await import('../../src/ws/ghost-reaper.ts')
    const { reapDeadSessions, _resetDeadSessionReaperState, DEAD_SESSION_GRACE_MS } = await import('../../src/ws/dead-session-reaper.ts')
    const { noteSubscriberCount, _forceTeardownNowForTests } = await import('../../src/ws/idle-teardown.ts')
    const statuses = async (ids: string[]) =>
      (await Promise.all(ids.map((id) => h.sql`SELECT status FROM sessions WHERE id = ${id}`))).map((r) => r[0]!.status)

    const pair = async () => {
      const extra = await addSession()
      const keep = await connectAgent()
      const lose = await connectAgent(extra.sessionHandle)
      const run = await reserve(keep.sessionId)
      return { keep, lose, run }
    }

    _resetGhostReaperState()
    let p = await pair()
    await h.sql`UPDATE sessions SET hostname = NULL, last_activity = now() - interval '1 hour' WHERE id = ${p.lose.sessionId}`
    expect(await reapGhostSessions(Date.now(), { listChannelSessionIds: () => [p.keep.sessionId, p.lose.sessionId] }))
      .toEqual([p.lose.sessionId])
    expect(await statuses([p.keep.sessionId, p.lose.sessionId])).toEqual(['online', 'offline'])
    expect((await openRuns()).map((r) => r.id)).toContain(p.run)

    _resetDeadSessionReaperState()
    await h.sql`DELETE FROM session_runs WHERE user_id = ${h.userId}`
    p = await pair()
    const deps = {
      listChannelSessionIds: () => [p.keep.sessionId, p.lose.sessionId],
      hostInventory: () => [{ liveSessionIds: new Set([p.keep.sessionId]) }],
    }
    const t0 = Date.now()
    expect(await reapDeadSessions(t0, deps)).toEqual([])
    expect(await reapDeadSessions(t0 + DEAD_SESSION_GRACE_MS, deps)).toEqual([p.lose.sessionId])
    expect(await statuses([p.keep.sessionId, p.lose.sessionId])).toEqual(['online', 'offline'])
    expect((await openRuns()).map((r) => r.id)).toContain(p.run)

    await h.sql`DELETE FROM session_runs WHERE user_id = ${h.userId}`
    p = await pair()
    noteSubscriberCount(p.keep.sessionId, 1)
    noteSubscriberCount(p.lose.sessionId, 0)
    _forceTeardownNowForTests(p.keep.sessionId)
    _forceTeardownNowForTests(p.lose.sessionId)
    const shutdowns = (ws: any) => ws.sent.filter((m: any) => m.type === 'shutdown').length
    expect([shutdowns(p.keep.ws), shutdowns(p.lose.ws)]).toEqual([0, 1])
    expect((await openRuns()).map((r) => r.id)).toContain(p.run)
  })

  test('QC-02: starts, refusals, stops and a supervisor disconnect leave no open run', async () => {
    process.env.REMO_SESSION_CAP_PER_REPO = '3'
    process.env.REMO_SESSION_CAP_PER_USER = '24'
    const sup = connectSupervisor()
    const ids = [primaryId, (await addSession()).sessionId, (await addSession()).sessionId, (await addSession()).sessionId]

    for (const id of ids.slice(0, 3)) expect((await launch(id)).status).toBe(202)
    expect((await openRuns()).map((r) => r.session_id).sort()).toEqual(ids.slice(0, 3).sort())

    // Refused: the repo cap, then the user cap, then the two shared-folder refusals.
    expect(await launch(ids[3]!)).toMatchObject({ status: 429, body: { error: 'at_capacity' } })
    process.env.REMO_SESSION_CAP_PER_REPO = '10'
    process.env.REMO_SESSION_CAP_PER_USER = '3'
    expect(await launch(ids[3]!)).toMatchObject({ status: 429, body: { error: 'at_capacity' } })
    const add = (body: object) => call('POST', `/api/sessions/${primaryId}/additional`, { mode: 'same_dir', ...body })
    process.env.REMO_SESSION_CAP_PER_USER = '24'
    expect(await add({})).toMatchObject({ status: 409, body: { error: 'shared_tree_ack_required' } })
    expect(await add({ branch: 'other', acknowledge_shared_tree: true })).toMatchObject({ status: 409, body: { error: 'branch_conflict' } })
    expect(await openRuns()).toHaveLength(3)

    // One run ends because its CLI exits, one because the user disconnects it.
    const [first] = await h.sql<{ id: string }[]>`SELECT id FROM session_runs WHERE session_id = ${ids[0]!} AND ended_at IS NULL`
    await agent.handleAgentMessage(sup, JSON.stringify({
      type: 'supervisor.state', state: 'idle', run_id: first!.id, last_exit: { code: 0, reason: 'stopped' },
    }))
    expect((await call('POST', `/api/sessions/${ids[1]}/disconnect`)).status).toBe(200)
    expect((await openRuns()).map((r) => r.session_id)).toEqual([ids[2]!])

    // A freed slot can be used again, then the supervisor's socket drops.
    expect((await launch(ids[3]!)).status).toBe(202)
    await agent.handleAgentClose(sup)
    expect(await openRuns()).toHaveLength(0)
    const [unbound] = await h.sql`SELECT count(*)::int AS n FROM session_runs WHERE user_id = ${h.userId} AND session_id IS NULL`
    expect(unbound!.n).toBe(0)
  })
})
