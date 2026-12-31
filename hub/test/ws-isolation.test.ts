/**
 * TENANT-02 (ISO-02): every message type on /ws/client and /ws/agent, sent by one account with the other account's
 * ids, delivers nothing to either side's wrong party and changes nothing of the other account's. A message type
 * without a case here fails the last test. Real Postgres in a throwaway schema; skips without REMO_E2E_DB_URL.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'bun:test'
import { randomUUID } from 'node:crypto'

const HAS_TEST_DB = !!process.env.REMO_E2E_DB_URL
const maybe = HAS_TEST_DB ? describe : describe.skip
const SCHEMA = `ttl_wsiso_${process.pid}_${Date.now()}`

if (HAS_TEST_DB) {
  const u = new URL(process.env.REMO_E2E_DB_URL!)
  u.searchParams.set('search_path', `${SCHEMA},public`)
  process.env.DATABASE_URL = u.toString()
}

type Role = 'browser' | 'agent' | 'supervisor'
type Ids = { session: string; run: string; req: string; own: string }
type Case = [Role, (b: Ids) => Record<string, unknown>]

const SECRET = 'secret-of-account-b'

const sid = (type: string, extra: Record<string, unknown> = {}) => (b: Ids) => ({ type, session_id: b.session, ...extra })
const usage = { input_tokens: 5, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cost_usd: 1, cost_source: 'sdk' }

const CASES: Record<string, Case> = {
  // /ws/client
  auth: ['browser', () => ({ type: 'auth', token: 'x' })],
  pong: ['browser', () => ({ type: 'pong' })],
  send_message: ['browser', sid('send_message', { id: randomUUID(), content: 'forged' })],
  subscribe: ['browser', sid('subscribe')],
  permission_response: ['browser', sid('permission_response', { request_id: 'r1', approved: true })],
  question_response: ['browser', sid('question_response', { request_id: 'r1', answer: 'forged' })],
  'term.input': ['browser', sid('term.input', { bytes: 'aGk=' })],
  'term.resize': ['browser', sid('term.resize', { cols: 80, rows: 24 })],
  'term.attach': ['browser', sid('term.attach')],
  'term.attach_file': ['browser', sid('term.attach_file', { filename: 'a.txt', data_b64: 'aGk=' })],
  'term.reattach': ['browser', sid('term.reattach')],
  'subscribe (own, then theirs)': ['browser', (b) => ({ type: 'subscribe', session_ids: [b.own, b.session] })],
  'subscribe (theirs, then own)': ['browser', (b) => ({ type: 'subscribe', session_ids: [b.session, b.own] })],
  // /ws/agent, a session's own socket
  'auth (/ws/agent)': ['agent', () => ({ type: 'auth', api_key: 'remo_forged', project_dir: '/w/b', hostname: 'host-b' })],
  'pong (/ws/agent)': ['agent', () => ({ type: 'pong' })],
  'term.data': ['agent', sid('term.data', { bytes: 'aGk=' })],
  thinking: ['agent', sid('thinking', { content: 'forged' })],
  text_delta: ['agent', sid('text_delta', { content: 'forged' })],
  tool_use: ['agent', sid('tool_use', { tool: 'Bash', tool_id: 't', input: {} })],
  tool_result: ['agent', sid('tool_result', { tool_id: 't', content: 'forged' })],
  status: ['agent', sid('status', { state: 'thinking' })],
  assistant_message: ['agent', sid('assistant_message', { content: 'forged' })],
  permission_request: ['agent', sid('permission_request', { request_id: 'r1', tool_name: 'Bash', tool_input: {} })],
  user_question: ['agent', sid('user_question', { request_id: 'r1', question: 'forged?' })],
  agent_log: ['agent', sid('agent_log', { message: 'forged' })],
  usage_report: ['agent', sid('usage_report', { usage: { five_hour: { utilization: 1, resets_at: new Date().toISOString() }, seven_day: { utilization: 1, resets_at: new Date().toISOString() } } })],
  usage_event: ['agent', sid('usage_event', usage)],
  // /ws/agent, a supervisor
  'supervisor.hello': ['supervisor', () => ({ type: 'supervisor.hello', hostname: 'host-b', version: '1', os: 'linux', roots: ['/w'] })],
  'supervisor.state': ['supervisor', (b) => ({ type: 'supervisor.state', state: 'idle', run_id: b.run, last_exit: { code: 0, reason: 'forged' } })],
  'supervisor.log': ['supervisor', (b) => ({ type: 'supervisor.log', level: 'info', message: 'forged', run_id: b.run })],
  'repo.scan_result': ['supervisor', (b) => ({ type: 'repo.scan_result', req_id: b.req, repos: [] })],
  'repo.op_result': ['supervisor', (b) => ({ type: 'repo.op_result', req_id: b.req, op: 'pull', ok: true })],
  'repo.clone_progress': ['supervisor', (b) => ({ type: 'repo.clone_progress', req_id: b.req, stage: 'clone', percent: 1 })],
  'supervisor.set_roots_ack': ['supervisor', (b) => ({ type: 'supervisor.set_roots_ack', req_id: b.req, ok: true, roots: [] })],
  'supervisor.rescan_ack': ['supervisor', (b) => ({ type: 'supervisor.rescan_ack', req_id: b.req, ok: true })],
  'supervisor.force_update_ack': ['supervisor', (b) => ({ type: 'supervisor.force_update_ack', req_id: b.req, ok: true })],
  'cloud_session.send_ack': ['supervisor', (b) => ({ type: 'cloud_session.send_ack', req_id: b.req, ok: true })],
  'supervisor.commands_sync': ['supervisor', () => ({ type: 'supervisor.commands_sync', commands: [] })],
  'supervisor.repo_inventory': ['supervisor', () => ({ type: 'supervisor.repo_inventory', scanned_at: new Date().toISOString(), repos: [] })],
  session_inventory: ['supervisor', (b) => ({ type: 'session_inventory', sessions: [{ session_id: b.session, status: 'running', cli_kind: 'claude', project_dir: '/w/b', started_at: new Date().toISOString() }] })],
  host_resources: ['supervisor', () => ({ type: 'host_resources', cpu_cores: 1, total_mem_mb: 1, free_mem_mb: 1, concurrency_budget: 1, source: 'host_fallback' })],
  slot_quota_report: ['supervisor', () => ({ type: 'slot_quota_report', account_slot: 'b', five_h_pct: 1, seven_d_pct: 1, resets_5h: null, resets_7d: null, fetched_at: new Date().toISOString() })],
  repo_create_progress: ['supervisor', (b) => ({ type: 'repo_create_progress', job_id: b.req, stage: 'commit' })],
  repo_create_failed: ['supervisor', (b) => ({ type: 'repo_create_failed', job_id: b.req, stage: 'commit', error: 'forged' })],
  run_started: ['supervisor', (b) => ({ type: 'run_started', run_id: b.run })],
  run_output: ['supervisor', (b) => ({ type: 'run_output', run_id: b.run, chunk: 'forged' })],
  run_finished: ['supervisor', (b) => ({ type: 'run_finished', run_id: b.run, exit_code: 0 })],
}

const fake = () => {
  const s = {
    sent: [] as any[],
    data: {} as any,
    readyState: 1,
    send(m: string) { s.sent.push(JSON.parse(m)); return m.length },
    close() { s.closed = true },
    closed: false,
  }
  return s
}

maybe('account isolation over the live channels (real Postgres, isolated schema)', () => {
  let admin: any
  let sql: any
  let client: typeof import('../src/ws/client.ts')
  let agent: typeof import('../src/ws/agent.ts')
  let registry: typeof import('../src/ws/registry.ts')
  let supervisors: typeof import('../src/ws/supervisor-registry.ts')

  beforeAll(async () => {
    const postgres = (await import('postgres')).default
    admin = postgres(process.env.REMO_E2E_DB_URL!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${SCHEMA}`)
    ;({ sql } = await import('../src/db/postgres.ts'))
    const { runMigrations } = await import('../src/db/migrate.ts')
    await runMigrations()
    client = await import('../src/ws/client.ts')
    agent = await import('../src/ws/agent.ts')
    registry = await import('../src/ws/registry.ts')
    supervisors = await import('../src/ws/supervisor-registry.ts')
  }, 120_000)

  afterAll(async () => {
    try { await sql?.end() } catch {}
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
      await admin.end()
    }
  })

  async function account(tag: string) {
    const user = (await sql`INSERT INTO users (email, license_status) VALUES (${`${tag}-${randomUUID()}@example.com`}, 'active') RETURNING id`)[0].id
    const key = (await sql`INSERT INTO api_keys (user_id, key_hash, name, purpose) VALUES (${user}, ${randomUUID()}, 'k', 'host') RETURNING id`)[0].id
    const sup = (await sql`INSERT INTO supervisors (user_id, api_key_id, hostname, roots) VALUES (${user}, ${key}, ${`host-${tag}`}, ARRAY['/w']) RETURNING id`)[0].id
    const session = (await sql`INSERT INTO sessions (user_id, name, project_dir, token_hash, hostname, status) VALUES (${user}, ${tag}, ${`/w/${tag}`}, ${randomUUID()}, ${`host-${tag}`}, 'online') RETURNING id`)[0].id
    const run = (await sql`INSERT INTO session_runs (user_id, session_id, supervisor_id, repo_path) VALUES (${user}, ${session}, ${sup}, ${`/w/${tag}`}) RETURNING id`)[0].id

    const browser = fake()
    const entry = registry.registerClient(user, browser as any)
    browser.data = { authenticated: true, userId: user, clientEntry: entry, msgCount: 0, msgWindowStart: Date.now(), writerId: `client:${tag}` }
    const channel = fake()
    channel.data = { authenticated: true, role: 'agent', userId: user, sessionId: session, messageCount: 0, windowStart: Date.now() }
    registry.registerChannel(session, user, channel as any)
    const host = fake()
    host.data = { authenticated: true, role: 'supervisor', userId: user, supervisorId: sup, apiKeyId: key, messageCount: 0, windowStart: Date.now(), sessionId: null }
    supervisors.registerSupervisor({ ws: host as any, supervisorId: sup, userId: user, apiKeyId: key, roots: ['/w'], hostname: `host-${tag}` })
    return { user, sup, session, run, browser, channel, host, entry }
  }
  type Account = Awaited<ReturnType<typeof account>>

  let a: Account
  let b: Account
  beforeEach(async () => {
    a = await account('a')
    b = await account('b')
    registry.subscribeClient(b.entry, [b.session])
    // Something of b's that no frame of a's may ever be answered with.
    await sql`UPDATE sessions SET name = ${SECRET} WHERE id = ${b.session}`
    await sql`INSERT INTO messages (session_id, role, content) VALUES (${b.session}, 'user', ${SECRET})`
    // A command sync replaces the sender's list, so each account starts with one.
    for (const x of [a, b]) await sql`INSERT INTO supervisor_commands (user_id, supervisor_id, kind, name, source, path) VALUES (${x.user}, ${x.sup}, 'command', 'seeded', 'user', '/w/seeded')`
  })

  /** Nothing of b's: not on b's own sockets, and nothing b owns in what a's sockets were sent. */
  const nothingCrossed = () => {
    expect([b.browser.sent, b.channel.sent, b.host.sent]).toEqual([[], [], []])
    const toA = JSON.stringify([a.browser.sent, a.channel.sent, a.host.sent])
    expect(toA).not.toContain(SECRET)
    expect(toA).not.toContain(b.user)
    expect([b.browser.closed, b.channel.closed, b.host.closed]).toEqual([false, false, false])
    expect(registry.getChannel(b.session)?.ws).toBe(b.channel as any)
  }

  /** Every row of the account's, in every table that records an owner, so a new table is covered unasked. */
  const state = async (x: Account) => {
    const owned = await sql`SELECT table_name FROM information_schema.columns WHERE table_schema = ${SCHEMA} AND column_name = 'user_id' ORDER BY table_name`
    expect(owned.length).toBeGreaterThan(20)
    const rows = await Promise.all([
      sql`SELECT to_jsonb(t)::text AS r FROM users t WHERE id = ${x.user}`,
      sql`SELECT to_jsonb(t)::text AS r FROM messages t WHERE session_id = ${x.session} ORDER BY 1`,
      ...owned.map((t: any) => sql`SELECT ${t.table_name}::text AS t, to_jsonb(t)::text AS r FROM ${sql(t.table_name)} t WHERE user_id::text = ${x.user} ORDER BY 2`),
    ])
    return JSON.stringify(rows)
  }

  async function deliver(role: Role, from: Account, frame: Record<string, unknown>) {
    const raw = JSON.stringify(frame)
    if (role === 'browser') await client.handleClientMessage(from.browser as any, raw)
    else await agent.handleAgentMessage((role === 'agent' ? from.channel : from.host) as any, raw)
  }

  test.each(Object.keys(CASES))('%s with the other account’s ids reaches nothing of theirs', async (type) => {
    const [role, frame] = CASES[type]!
    // A supervisor request of b's that only b's supervisor may answer.
    let answered = false
    const req = randomUUID()
    void supervisors.sendRequest(b.sup, { type: 'repo.scan', req_id: req }, 60_000).then(() => { answered = true }, () => {})
    for (const s of [a.browser, a.channel, a.host, b.browser, b.channel, b.host]) s.sent.length = 0
    const before = await state(b)

    const sent = frame({ session: b.session, run: b.run, req, own: a.session })
    // A frame the schema rejects would pass every check below without reaching a handler.
    const schema = String(type).startsWith('term.') ? (await import('../src/ws/term-protocol.ts')).TermFrame
      : role === 'browser' ? (await import('../src/ws/protocol.ts')).ClientInbound
        : (await import('../src/ws/agent-protocol.ts')).AgentInbound
    expect(schema.safeParse(sent).error?.issues ?? []).toEqual([])
    await deliver(role, a, sent)
    await Bun.sleep(30) // fire-and-forget fan-out

    nothingCrossed()
    expect(await state(b)).toBe(before)
    expect(answered).toBe(false)
    // Nor did a start watching the session.
    a.browser.sent.length = 0
    registry.broadcastToSubscribers(b.session, { type: 'probe' })
    expect(a.browser.sent).toEqual([])
  })

  test('the harness does reach an account’s own session', async () => {
    registry.subscribeClient(a.entry, [a.session])
    await deliver('browser', a, { type: 'send_message', session_id: a.session, id: randomUUID(), content: 'mine' })
    expect(a.channel.sent.map((m) => m.type)).toContain('user_message')
    a.browser.sent.length = 0
    await deliver('agent', a, { type: 'assistant_message', session_id: a.session, content: 'reply' })
    expect(a.browser.sent.map((m) => m.type)).toContain('message')
  })

  test('a command sync replaces the sender’s own list, never the other account’s', async () => {
    const commands = (x: Account) => sql`SELECT name FROM supervisor_commands WHERE user_id = ${x.user}`
    await deliver('supervisor', a, { type: 'supervisor.commands_sync', commands: [] })
    await Bun.sleep(30)
    expect((await commands(a)).map((r: any) => r.name)).toEqual([])
    expect((await commands(b)).map((r: any) => r.name)).toEqual(['seeded'])
  })

  // Both accounts use the same slot name, host name, folder and GitHub repo, so only the account keeps them apart.
  test('a slot quota report writes the sender’s own row, never the other account’s', async () => {
    for (const x of [a, b]) supervisors.getSupervisor(x.sup)!.accountSlot = 'slot-1'
    const report = (pct: number) => ({ type: 'slot_quota_report', account_slot: 'slot-1', five_h_pct: pct, seven_d_pct: pct, resets_5h: null, resets_7d: null, fetched_at: new Date().toISOString() })
    const rows = (x: Account) => sql`SELECT account_id, five_h_pct::float8 AS pct, source FROM corch_quota_accounts WHERE user_id = ${x.user}`
    await deliver('supervisor', b, report(11))
    const theirs = await rows(b)
    expect(theirs.map((r: any) => r.pct)).toEqual([11])

    await deliver('supervisor', a, report(99))
    expect((await rows(a)).map((r: any) => r.pct)).toEqual([99])
    expect(await rows(b)).toEqual(theirs)
  })

  test('a repo inventory writes the sender’s own rows, never the other account’s', async () => {
    supervisors.getSupervisor(a.sup)!.hostname = 'host-b'
    const github = { owner: 'acme', repo: 'shared' }
    await sql`UPDATE sessions SET repo_key = 'github://acme/shared', github_owner = 'acme', github_repo = 'shared' WHERE id = ${b.session}`
    await sql`INSERT INTO pending_local_repos (user_id, hostname, project_dir, is_git_repo) VALUES (${b.user}, 'host-b', '/w/plain', false)`
    const pending = (x: Account) => sql`SELECT * FROM pending_local_repos WHERE user_id = ${x.user}`
    const before = [await state(b), JSON.stringify(await pending(b))]
    for (const s of [a.browser, a.channel, a.host, b.browser, b.channel, b.host]) s.sent.length = 0

    const repo = (local_path: string, git_origin_github: typeof github | null) =>
      ({ local_path, is_git_repo: true, is_worktree: false, worktree_parent_path: null, git_remote: null, git_origin_github })
    await deliver('supervisor', a, { type: 'supervisor.repo_inventory', scanned_at: new Date().toISOString(), repos: [repo('/w/b', github), repo('/w/plain', null)] })
    await Bun.sleep(30)

    nothingCrossed()
    expect([await state(b), JSON.stringify(await pending(b))]).toEqual(before)
    // The sender got its own rows from the same frame, so it did reach the writes.
    expect((await pending(a)).map((r: any) => r.project_dir)).toEqual(['/w/plain'])
    expect((await sql`SELECT id FROM sessions WHERE user_id = ${a.user} AND repo_key = 'github://acme/shared'`).length).toBe(1)
  })

  test('a browser sign-in gets its own account’s sessions and nothing of another’s', async () => {
    const { createAuthSession } = await import('../src/db/dal.ts')
    const window = { utilization: 42, resets_at: new Date().toISOString() }
    await deliver('agent', b, { type: 'usage_report', session_id: b.session, usage: { five_hour: window, seven_day: window } })
    const { token } = await createAuthSession({ userId: a.user, ttlSeconds: 600 })
    const ws = fake()
    ws.data = client.buildClientWsData(`__Host-remo_sid=${token}`)
    for (const s of [b.browser, b.channel, b.host]) s.sent.length = 0

    await client.handleClientMessage(ws as any, JSON.stringify({ type: 'auth', token: 'x' }))
    await Bun.sleep(30)

    expect(ws.sent.map((m) => m.type)).toContain('auth_ok')
    expect(ws.sent.find((m) => m.type === 'session_list').sessions.map((s: any) => s.id)).toEqual([a.session])
    // b reported subscription usage above; a has none, so nothing of the kind may be sent.
    expect(ws.sent.map((m) => m.type)).not.toContain('subscription_usage')
    const sent = JSON.stringify(ws.sent)
    for (const theirs of [SECRET, b.session, b.user, b.sup]) expect(sent).not.toContain(theirs)
    expect([b.browser.sent, b.channel.sent, b.host.sent]).toEqual([[], [], []])
  })

  test('an agent sign-in with a’s key and b’s session handle binds nothing of b’s', async () => {
    const { hashToken } = await import('../src/lib/crypto.ts')
    const key = `remo_${randomUUID()}`
    await sql`INSERT INTO api_keys (user_id, key_hash, name, purpose) VALUES (${a.user}, ${await hashToken(key)}, 'agent', 'host')`
    const handle = async (x: Account) => {
      const h = randomUUID()
      await sql`UPDATE sessions SET session_handle = ${h}, concurrent_writes_acknowledged = true WHERE id = ${x.session}`
      return h
    }
    const signIn = async (session_handle: string, tag: string) => {
      const ws = fake()
      ws.data = { ...agent.createAgentWsData() }
      await agent.handleAgentMessage(ws as any, JSON.stringify({ type: 'auth', api_key: key, project_dir: `/w/${tag}`, hostname: `host-${tag}`, session_handle }))
      clearInterval(ws.data.heartbeatTimer)
      return ws
    }
    const [mine, theirs] = [await handle(a), await handle(b)]
    for (const s of [a.browser, a.channel, a.host, b.browser, b.channel, b.host]) s.sent.length = 0
    const before = await state(b)

    const refused = await signIn(theirs, 'b')
    expect(refused.data.sessionId).not.toBe(b.session)
    expect(JSON.stringify(refused.sent)).not.toContain(SECRET)
    nothingCrossed()
    expect(await state(b)).toBe(before)

    // The same frame with a's own handle binds, so the refusal above came from ownership.
    expect((await signIn(mine, 'a')).data.sessionId).toBe(a.session)
  })

  test('a supervisor cannot stream terminal output into another account’s session, even on a shared hostname', async () => {
    await sql`UPDATE sessions SET hostname = 'host-a' WHERE id = ${b.session}`
    supervisors.getSupervisor(a.sup)!.sessionInventory = [a.session, b.session].map((session_id) => ({ session_id }) as any)
    registry.subscribeClient(a.entry, [a.session])
    for (const s of [a.browser, b.browser]) s.sent.length = 0

    await deliver('supervisor', a, { type: 'term.data', session_id: b.session, bytes: 'aGk=' })
    await Bun.sleep(30)
    expect(b.browser.sent).toEqual([])
    await deliver('supervisor', a, { type: 'term.data', session_id: a.session, bytes: 'aGk=' })
    await Bun.sleep(30)
    expect(a.browser.sent.map((m) => m.type)).toEqual(['term.data'])
  })

  test('a Telegram default pointing at another account’s session gets none of its replies', async () => {
    const { getUsersWithTelegramDefaultSession } = await import('../src/db/dal.ts')
    await sql`UPDATE users SET telegram_chat_id = ${Date.now()}, telegram_default_session_id = ${b.session} WHERE id = ${a.user}`
    expect(await getUsersWithTelegramDefaultSession(b.session)).toEqual([])
    await sql`UPDATE users SET telegram_default_session_id = ${a.session} WHERE id = ${a.user}`
    expect((await getUsersWithTelegramDefaultSession(a.session)).map((u) => u.id)).toEqual([a.user])
  })

  // The run and repo-job handlers keep their own in-memory records. Without one of b's, a frame
  // naming b's id reaches nothing whether or not the owner is checked.
  const asSupervisor = (from: Account, frame: Record<string, unknown>) => deliver('supervisor', from, frame)
  const runFrames = (run_id: string) => [
    { type: 'run_started', run_id }, { type: 'run_output', run_id, chunk: 'forged' }, { type: 'run_finished', run_id, exit_code: 1 },
  ]

  test('another account’s supervisor cannot drive a pending scheduled run', async () => {
    const { sendSupervisorTask } = await import('../src/scheduler/senders/supervisor.ts')
    await sql`INSERT INTO supervisor_commands (user_id, supervisor_id, kind, name, source, path) VALUES (${b.user}, ${b.sup}, 'command', 'noop', 'user', '/w/noop')`
    const runId = randomUUID()
    await sendSupervisorTask({ id: randomUUID(), payload: { command: 'noop' } } as any,
      { runId, taskId: randomUUID(), userId: b.user, target: { supervisorId: b.sup, supervisorSocket: b.host as any } })
    b.browser.sent.length = 0
    for (const frame of runFrames(runId)) await asSupervisor(a, frame)
    expect(b.browser.sent).toEqual([])
    // b's own supervisor still finds it.
    await asSupervisor(b, { type: 'run_output', run_id: runId, chunk: 'mine' })
    expect(b.browser.sent.map((m) => m.type)).toEqual(['scheduled_run_progress'])
  })

  test('another account’s supervisor cannot finish a polled TEAB run', async () => {
    const teab = await import('../src/scheduler/senders/teab.ts')
    const runId = randomUUID()
    teab.startTeabPoll({ runId, taskId: randomUUID(), userId: b.user, supervisorId: b.sup })
    try {
      for (const frame of runFrames(runId)) await asSupervisor(a, frame)
      expect(teab._getTeabPoll(runId)?.terminal).toBe(false)
      await asSupervisor(b, { type: 'run_finished', run_id: runId, exit_code: 1 })
      expect(teab._getTeabPoll(runId)?.terminal ?? true).toBe(true)
    } finally {
      teab._resetTeabPolls()
    }
  })

  test('another account’s supervisor cannot answer a pending host read', async () => {
    const { runSupervisorReadCommand } = await import('../src/ext/supervisor-read.ts')
    b.host.sent.length = 0
    let answer: any
    const pendingRead = runSupervisorReadCommand(b.sup, b.user, 'session_memory', [], 60_000).then((r) => { answer = r })
    const runId = b.host.sent[0].run_id as string
    for (const frame of runFrames(runId)) await asSupervisor(a, frame)
    await Bun.sleep(10)
    expect(answer).toBeUndefined()
    await asSupervisor(b, { type: 'run_finished', run_id: runId, exit_code: 0, snippet: 'mine' })
    await pendingRead
    expect(answer.snippet).toBe('mine')
  })

  test('another account’s supervisor cannot move a repo-creation job', async () => {
    const jobs = await import('../src/lib/github-repo-job.ts')
    const { job_id } = jobs.enqueueCreateGithubRepoJob({ user_id: b.user, session_id: b.session, local_path: '/w/b', name: 'x', visibility: 'private' })
    // With no GitHub credential the job's own run ends at once; after that only a supervisor frame moves it.
    for (let i = 0; i < 100 && jobs.getJob(job_id)?.stage !== 'failed'; i++) await Bun.sleep(20)
    expect(jobs.getJob(job_id)?.stage).toBe('failed')
    b.browser.sent.length = 0
    await asSupervisor(a, { type: 'repo_create_progress', job_id, stage: 'done' })
    await asSupervisor(a, { type: 'repo_create_failed', job_id, stage: 'commit', error: 'forged' })
    expect(b.browser.sent).toEqual([])
    await asSupervisor(b, { type: 'repo_create_progress', job_id, stage: 'done' })
    expect(jobs.getJob(job_id)?.stage).toBe('done')
  })

  test('a usage event that cannot be stored marks the sender’s session, never the other account’s', async () => {
    const loss = await import('../src/usage/attribution-loss.ts')
    loss.resetUsageAttributionLoss()
    // Postgres refuses a NUL byte, so the insert fails.
    await deliver('agent', a, { type: 'usage_event', session_id: b.session, model: '\u0000', ...usage })
    expect(loss.usageAttributionLostSince(a.session, new Date(0))).toBe(true)
    expect(loss.usageAttributionLostSince(b.session, new Date(0))).toBe(false)
  })

  test('every message type has a case, on each socket that accepts it', async () => {
    const { ClientInbound } = await import('../src/ws/protocol.ts')
    const { AgentInbound } = await import('../src/ws/agent-protocol.ts')
    const term = await import('../src/ws/term-protocol.ts')
    const named = [
      ...ClientInbound.options.map((o: any) => `client:${(o.shape ?? o._def.schema.shape).type.value}`),
      ...AgentInbound.options.map((o: any) => `agent:${o.shape.type.value}`),
      ...[...term.CLIENT_TO_HUB_TERM_TYPES].map((t) => `client:${t}`),
      ...[...term.AGENT_TO_HUB_TERM_TYPES].map((t) => `agent:${t}`),
    ]
    const ids = { session: randomUUID(), run: randomUUID(), req: randomUUID(), own: randomUUID() }
    const covered = new Set(Object.values(CASES).map(([role, frame]) => `${role === 'browser' ? 'client' : 'agent'}:${frame(ids).type}`))
    expect(named.filter((t) => !covered.has(t))).toEqual([])
  })
})
