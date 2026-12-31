// TENANT-01: one account can never read or change another account's data through the REST API.
//
// Drives the REAL app (auth, license gate, CSRF, rate limits, routers) on real Postgres. Every route
// under /api that takes an id in its path is found from the app's own route table, so a new route is
// probed without anyone remembering to add it. Account B calls each with account A's ids.
// Skips only when REMO_E2E_DB_URL is unset.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

const MARK = 'tenantAsecret'

// Public by design: the path itself carries a secret or signature that is checked there.
const PUBLIC = [
  /^\/api\/feedback\/:token$/,
  /^\/api\/sentry\//,
  /^\/api\/coolify\/webhook\//,
  /^\/api\/revanote\/webhook\//,
  /^\/api\/telegram\/webhook\//,
]

maybeDescribe('tenant isolation e2e', () => {
  let a: Harness
  let b: Harness
  let app: typeof import('../../src/index.ts')['app']
  let ids: Record<string, string>
  const spares: Harness[] = []
  const auth: Record<string, Record<string, string>> = {}

  const call = async (who: 'a' | 'b', method: string, path: string, body?: unknown, bearer = false) => {
    const headers = { ...auth[bearer ? `${who}Key` : who], 'content-type': 'application/json' }
    const res = await app.request(path, {
      method,
      headers,
      ...(method === 'GET' || method === 'DELETE' ? {} : { body: JSON.stringify(body ?? {}) }),
    })
    const stream = res.headers.get('content-type')?.includes('text/event-stream')
    if (stream) await res.body?.cancel()
    return { status: res.status, text: stream ? '' : await res.text() }
  }

  /** The id that belongs in one path parameter of one route. */
  const fill = (route: string) =>
    route.replace(/:([a-zA-Z_]+)/g, (_m, name: string, at: number) => {
      const head = route.slice(0, at)
      if (name === 'sid' || name === 'sessionId') return ids.session
      if (name === 'run_id') return ids.run
      if (name === 'taskId') return ids.orchTask
      if (name === 'rowId') return ids.row
      if (name === 'project_id') return ids.errorProject
      if (name === 'token_hash') return ids.feedback
      if (name === 'ask_id') return ids.ask
      if (name === 'work_id') return ids.work
      if (name === 'repo_ident') return encodeURIComponent(ids.repo)
      if (name === 'owner') return MARK
      if (name === 'repo') return MARK
      if (/chat-tabs\/$/.test(head)) return ids.tab
      if (/repo-groups\/$/.test(head)) return ids.group
      if (/error-projects\/$/.test(head)) return ids.errorProject
      if (/errors\/$/.test(head)) return ids.error
      if (/error-runs\/$/.test(head)) return ids.errorRun
      if (/scheduled-tasks\/$/.test(head)) return ids.task
      if (/mappings\/$/.test(head)) return ids.mapping
      if (/annotations\/$/.test(head)) return ids.annotation
      if (/supervisors\/$/.test(head)) return ids.supervisor
      if (/corch\/projects\/$/.test(head)) return ids.corchProject
      if (/corch\/work-items\/$/.test(head)) return ids.corchItem
      if (/api-keys\/$/.test(head)) return ids.apiKey
      if (/users\/$/.test(head)) return a.userId
      if (/(sessions|messages|permissions|transcripts)\/$/.test(head)) return ids.session
      // A probe with an id of the wrong kind proves nothing: name the right one here.
      throw new Error(`no seeded id for :${name} in ${route}`)
    })

  /** Every row of account A that a route could reach, as one comparable string. */
  const snapshot = async () => {
    const q = a.sql
    const u = a.userId
    const rows = await Promise.all([
      q`SELECT id, name, status, deleted_at, token_hash, auto_nudge, dangerously_skip_permissions, runner_type FROM sessions WHERE user_id = ${u} ORDER BY id`,
      q`SELECT content, role FROM messages WHERE session_id = ${ids.session} ORDER BY id`,
      q`SELECT id, name FROM chat_tabs WHERE user_id = ${u}`,
      q`SELECT tab_id, session_id FROM chat_tab_sessions WHERE tab_id = ${ids.tab}`,
      q`SELECT id, name FROM repo_groups WHERE user_id = ${u}`,
      q`SELECT repo_ident FROM repo_group_members WHERE user_id = ${u}`,
      q`SELECT * FROM error_projects WHERE user_id = ${u}`,
      q`SELECT * FROM errors WHERE project_id = ${ids.errorProject}`,
      q`SELECT * FROM error_runs WHERE project_id = ${ids.errorProject}`,
      q`SELECT * FROM scheduled_tasks WHERE user_id = ${u} ORDER BY id`,
      q`SELECT * FROM scheduled_task_runs WHERE user_id = ${u} ORDER BY id`,
      q`SELECT * FROM orchestrator_rows WHERE task_id = ${ids.orchTask}`,
      q`SELECT * FROM annotations WHERE user_id = ${u}`,
      q`SELECT * FROM session_asks WHERE user_id = ${u}`,
      q`SELECT * FROM work_runs WHERE user_id = ${u}`,
      q`SELECT * FROM corch_projects WHERE user_id = ${u}`,
      q`SELECT * FROM corch_work_items WHERE user_id = ${u}`,
      q`SELECT * FROM revanote_app_mappings WHERE user_id = ${u}`,
      q`SELECT * FROM feedback_keys WHERE user_id = ${u}`,
      q`SELECT * FROM supervisors WHERE user_id = ${u}`,
      q`SELECT id, name, revoked_at FROM api_keys WHERE user_id = ${u} ORDER BY id`,
    ])
    return JSON.stringify(rows)
  }

  /** A licensed session and a fully scoped API key for one account. */
  const signIn = async (who: 'a' | 'b', h: Harness) => {
    const dal = await import('../../src/db/dal.ts')
    // Licensed, so a refusal below is about ownership and not about the license.
    await h.sql`UPDATE users SET license_status = 'ACTIVE', license_checked_at = now() WHERE id = ${h.userId}`
    const s = await dal.createAuthSession({ userId: h.userId, ttlSeconds: 3600 })
    const csrf = 'c'.repeat(32)
    auth[who] = { cookie: `__Host-remo_sid=${s.token}; csrf_token=${csrf}`, 'x-csrf-token': csrf }
    const raw = `remokey_${randomBytes(24).toString('base64url')}`
    const key: any = await dal.createApiKey(h.userId, createHash('sha256').update(raw).digest('hex'), who === 'a' ? MARK : 'b-key', {
      purpose: 'external',
      scopes: ['ext:read', 'ext:ask', 'ext:work', 'ext:launch', 'chat:session'],
    } as any)
    auth[`${who}Key`] = { authorization: `Bearer ${raw}` }
    if (who === 'a') ids = { apiKey: key.id }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    a = await setupHarness()
    b = await setupHarness()
    ;({ app } = await import('../../src/index.ts'))

    await signIn('a', a)
    await signIn('b', b)

    const q = a.sql
    const u = a.userId
    const one = async (p: Promise<any>) => String((await p)[0].id)
    Object.assign(ids, { session: a.sessionId, repo: `github://${MARK}/repo`, feedback: randomUUID() })
    await q`UPDATE sessions SET name = ${MARK} WHERE id = ${a.sessionId}`
    await q`INSERT INTO messages (session_id, role, content) VALUES (${a.sessionId}, 'user', ${MARK})`
    ids.tab = await one(q`INSERT INTO chat_tabs (user_id, name) VALUES (${u}, ${MARK}) RETURNING id`)
    await q`INSERT INTO chat_tab_sessions (tab_id, session_id) VALUES (${ids.tab}, ${a.sessionId})`
    ids.group = await one(q`INSERT INTO repo_groups (user_id, name) VALUES (${u}, ${MARK}) RETURNING id`)
    await q`INSERT INTO repo_group_members (group_id, user_id, repo_ident) VALUES (${ids.group}, ${u}, ${ids.repo})`
    ids.errorProject = await one(q`INSERT INTO error_projects (user_id, name, sentry_key) VALUES (${u}, ${MARK}, ${randomUUID()}) RETURNING id`)
    ids.error = await one(q`INSERT INTO errors (project_id, fingerprint, error_type, error_value) VALUES (${ids.errorProject}, ${randomUUID()}, ${MARK}, ${MARK}) RETURNING id`)
    ids.errorRun = await one(q`INSERT INTO error_runs (error_id, project_id, session_id) VALUES (${ids.error}, ${ids.errorProject}, ${a.sessionId}) RETURNING id`)
    ids.task = await one(q`INSERT INTO scheduled_tasks (user_id, name, cron_expression, prompt) VALUES (${u}, ${MARK}, '0 9 * * *', ${MARK}) RETURNING id`)
    ids.run = await one(q`INSERT INTO scheduled_task_runs (task_id, user_id) VALUES (${ids.task}, ${u}) RETURNING id`)
    const { createOrchestratorTaskForSession } = await import('../../src/db/orchestrator-rows-dal.ts')
    ids.orchTask = (await createOrchestratorTaskForSession(u, a.sessionId, { name: MARK })).id
    ids.row = await one(q`INSERT INTO orchestrator_rows (task_id, command) VALUES (${ids.orchTask}, ${MARK}) RETURNING id`)
    ids.mapping = await one(q`INSERT INTO revanote_app_mappings (user_id, hostname_pattern, repo_path) VALUES (${u}, ${MARK}, ${MARK}) RETURNING id`)
    ids.annotation = await one(q`INSERT INTO annotations (user_id, annotation_id_external, page_url, comment, callback_url, session_id, payload_raw, status)
      VALUES (${u}, ${randomUUID()}, ${MARK}, ${MARK}, ${MARK}, ${a.sessionId}, '{}'::jsonb, 'failed') RETURNING id`)
    ids.ask = await one(q`INSERT INTO session_asks (user_id, session_id, target_session_id, question, status) VALUES (${u}, ${a.sessionId}, ${a.sessionId}, ${MARK}, 'answered') RETURNING id`)
    ids.work = await one(q`INSERT INTO work_runs (user_id, session_id, repo_ident, site_key, request_text, prompt, nonce, status)
      VALUES (${u}, ${a.sessionId}, ${ids.repo}, ${MARK}, ${MARK}, ${MARK}, ${randomUUID()}, 'failed') RETURNING id`)
    ids.corchProject = await one(q`INSERT INTO corch_projects (user_id, repo_ident) VALUES (${u}, ${ids.repo}) RETURNING id`)
    ids.corchItem = await one(q`INSERT INTO corch_work_items (user_id, project_id, source, source_ref, title, branch)
      VALUES (${u}, ${ids.corchProject}, 'manual', ${randomUUID()}, ${MARK}, 'corch/x') RETURNING id`)
    await q`INSERT INTO feedback_keys (token_hash, session_id, user_id, label) VALUES (${ids.feedback}, ${a.sessionId}, ${u}, ${MARK})`
    ids.supervisor = await one(q`INSERT INTO supervisors (user_id, api_key_id, hostname) VALUES (${u}, ${ids.apiKey}, ${MARK}) RETURNING id`)
  }, 120_000)

  afterAll(async () => {
    if (a) {
      for (const x of [b, ...spares]) await teardownHarness(x)
      await teardownHarness(a)
    }
  })

  const paramRoutes = () => {
    const seen = new Set<string>()
    return app.routes
      .filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/') && r.path.includes(':'))
      .filter((r) => !PUBLIC.some((p) => p.test(r.path)))
      .filter((r) => !seen.has(`${r.method} ${r.path}`) && !!seen.add(`${r.method} ${r.path}`))
  }

  /** Lists that answer only when told which of the account's things to list. */
  const filtered = (): [path: string, rowId: string][] => [
    [`/api/errors?project_id=${ids.errorProject}`, ids.error],
    [`/api/error-runs?error_id=${ids.error}`, ids.errorRun],
    [`/api/scheduled-task-runs?task_id=${ids.task}`, ids.run],
    [`/api/sessions/messages?ids=${ids.session}`, MARK],
    [`/api/revanote/mappings/resolve?host=${MARK}`, ids.mapping],
  ]

  test('control: account A sees its own data, so the ids and markers are real', async () => {
    for (const path of [
      '/api/sessions', `/api/messages/${ids.session}`, '/api/chat-tabs', '/api/repo-groups', '/api/error-projects',
      `/api/errors/${ids.error}`, '/api/scheduled-tasks', `/api/scheduled-tasks/${ids.task}`, '/api/api-keys',
      '/api/supervisors', '/api/feedback-keys', '/api/revanote/mappings',
      `/api/revanote/annotations/${ids.annotation}`, '/api/corch/projects', '/api/corch/work-items',
      `/api/orchestrator-tasks/${ids.session}`,
    ]) {
      const res = await call('a', 'GET', path)
      expect([path, res.status, res.text.includes(MARK)]).toEqual([path, 200, true])
    }
    for (const [path, row] of filtered()) {
      const res = await call('a', 'GET', path)
      expect([path, res.status, res.text.includes(row)]).toEqual([path, 200, true])
    }
    for (const path of [`/api/ext/work/${ids.work}`, `/api/ext/sessions/${ids.session}/ask/${ids.ask}`]) {
      expect([path, (await call('a', 'GET', path, undefined, true)).status]).toEqual([path, 200])
    }
  })

  test('account B gets nothing of A from any route that takes an id, and changes nothing', async () => {
    const before = await snapshot()
    const routes = paramRoutes()
    expect(routes.length).toBeGreaterThan(60)
    const answered: string[] = []
    const leaked: string[] = []
    // Valid enough to get past input checks, so the refusal comes from the ownership check.
    const body = {
      name: 'x', enabled: false, content: 'x', session_id: ids.session, repo_ident: ids.repo,
      auto_nudge: true, runner_type: 'stream-json', ordered_session_ids: [ids.session], repo_idents: [ids.repo],
      prompt: 'x', question: 'x', request_id: 'x', approved: true, answer: 'x', command: 'x', row_ids: [ids.row],
    }
    // Routes whose schema rejects unknown keys or needs a particular field.
    const only: Record<string, unknown> = {
      '/api/revanote/mappings/:id': { enabled: false },
      '/api/orchestrator-tasks/:taskId': { lifecycle_stage: 'beta' },
      '/api/corch/projects/:id': { priority: 1 },
      '/api/sessions/:id/additional': {},
      '/api/corch/work-items/:id': { priority: 1 },
    }
    for (const r of routes) {
      const bearer = r.path.startsWith('/api/ext/') || r.path.startsWith('/api/chat/')
      let res = await call('b', r.method, fill(r.path), only[r.path] ?? body, bearer)
      // Changes are limited per account (10 a minute). Carry on as a fresh second account.
      if (res.status === 429) {
        const fresh = await setupHarness()
        spares.push(fresh)
        await signIn('b', fresh)
        res = await call('b', r.method, fill(r.path), only[r.path] ?? body, bearer)
      }
      // A route that needs something this test hub lacks (the GitHub app) answers 503 before anything else.
      if (res.status === 503 && res.text.includes('not configured')) continue
      // Anything but "not yours" or "not found" is a finding: a 400 would mean ownership was never reached.
      if (res.status !== 403 && res.status !== 404) answered.push(`${r.method} ${r.path} ${res.status}`)
      if (res.text.includes(MARK) && !r.path.startsWith('/api/github/')) leaked.push(`${r.method} ${r.path}`)
    }
    expect(leaked).toEqual([])
    expect(answered.sort()).toEqual([])
    expect(await snapshot()).toBe(before)
  }, 120_000)

  test('no list route shows B anything of A', async () => {
    const leaked: string[] = []
    const lists = new Set(app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/') && !r.path.includes(':') && !r.path.includes('*')).map((r) => r.path))
    for (const [path, row] of filtered()) {
      const res = await call('b', 'GET', path)
      // A 400 would mean ownership was never reached.
      // A path that carries the marker is echoed back, so only the row itself counts there.
      const marked = !path.includes(MARK) && res.text.includes(MARK)
      if (![200, 403, 404].includes(res.status) || res.text.includes(row) || marked) leaked.push(path)
    }
    for (const path of lists) {
      const res = await call('b', 'GET', path, undefined, path.startsWith('/api/ext/') || path.startsWith('/api/chat/'))
      if (res.text.includes(MARK) || res.text.includes(a.userId)) leaked.push(path)
    }
    expect(lists.size).toBeGreaterThan(20)
    expect(leaked).toEqual([])
  }, 120_000)
})
