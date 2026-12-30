// Every id that arrives from outside is checked against the signed-in account, on real Postgres:
// account A names things that belong to account B and nothing of B's is read, changed or reached.
// Also: actions that spend a hub-wide credential are limited to the operator account.
// Skips only when REMO_E2E_DB_URL is unset.
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

maybeDescribe('id ownership e2e', () => {
  let a: Harness // the account making the requests (not the operator)
  let b: Harness // the account whose things are named
  let op: Harness // the hub operator
  let supA: string
  let supB: string
  let installationB: number
  let app: Hono<any>
  const realFetch = globalThis.fetch
  const outbound: string[] = []
  const envBefore = { ...process.env }

  const call = async (userId: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'x-user': userId, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json().catch(() => null)) as any }
  }

  /** A socket that records what the hub sends it. */
  const socket = (data: Record<string, unknown> = {}) => {
    const sent: any[] = []
    return { sent, data: data as any, send: (s: string) => void sent.push(JSON.parse(s)), close: () => {} }
  }

  async function seedSupervisor(x: Harness, hostname: string): Promise<string> {
    const [key] = await x.sql<{ id: string }[]>`
      INSERT INTO api_keys (user_id, key_hash, name) VALUES (${x.userId}, ${'kh-' + randomUUID()}, ${'k-' + randomUUID()}) RETURNING id`
    const [sup] = await x.sql<{ id: string }[]>`
      INSERT INTO supervisors (user_id, api_key_id, hostname, roots) VALUES (${x.userId}, ${key!.id}, ${hostname}, ${['/w']}) RETURNING id`
    return sup!.id
  }

  const messageCount = async (sessionId: string) => {
    const [r] = await a.sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM messages WHERE session_id = ${sessionId}`
    return r!.n
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    process.env.TITANIUM_BYPASS = 'true'
    process.env.GITHUB_APP_ID = '1'
    process.env.GITHUB_APP_SLUG = 'e2e'
    process.env.GITHUB_APP_PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs1', format: 'pem' }) as string
    process.env.COOLIFY_TOKEN = 'e2e-token'
    process.env.COOLIFY_BASE_URL = 'https://coolify.invalid'
    process.env.GATEWAY_URL = 'https://gateway.invalid'
    process.env.GATEWAY_API_KEY = 'e2e-key'

    a = await setupHarness()
    b = await setupHarness()
    op = await setupHarness()
    await op.sql`UPDATE users SET role = 'admin' WHERE id = ${op.userId}`
    supA = await seedSupervisor(a, 'host-a')
    supB = await seedSupervisor(b, 'host-b')
    installationB = Math.floor(Math.random() * 1e12)
    await b.sql`INSERT INTO github_installations (id, user_id, account_login, account_type)
      VALUES (${installationB}, ${b.userId}, 'b-org', 'Organization')`

    globalThis.fetch = (async (input: any) => {
      outbound.push(String(input?.url ?? input))
      return new Response(JSON.stringify([{ id: installationB, account: { login: 'b-org', type: 'Organization' } }]), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const { sessions } = await import('../../src/api/sessions.ts')
    const { supervisors } = await import('../../src/api/supervisors.ts')
    const { github } = await import('../../src/api/github.ts')
    const { scheduledTasks } = await import('../../src/api/scheduled-tasks.ts')
    const { errorSetup } = await import('../../src/api/error-setup.ts')
    app = new Hono()
    app.use('*', async (c, next) => {
      c.set('userId', c.req.header('x-user') ?? '')
      await next()
    })
    app.route('/api/sessions', sessions)
    app.route('/api/supervisors', supervisors)
    app.route('/api/github', github)
    app.route('/api/scheduled-tasks', scheduledTasks)
    app.route('/api/error-setup', errorSetup)
  }, 60_000)

  beforeEach(() => { outbound.length = 0 })

  afterAll(async () => {
    globalThis.fetch = realFetch
    const { unregisterSupervisor } = await import('../../src/ws/supervisor-registry.ts')
    if (supA) unregisterSupervisor(supA)
    if (supB) unregisterSupervisor(supB)
    for (const k of Object.keys(process.env)) if (!(k in envBefore)) delete process.env[k]
    Object.assign(process.env, envBefore)
    if (!a) return
    await teardownHarness(op)
    await teardownHarness(b)
    await teardownHarness(a)
  })

  test('deleting a session: another account’s live session is not touched', async () => {
    const { registerChannel, unregisterChannel } = await import('../../src/ws/registry.ts')
    const channel = socket()
    registerChannel(b.sessionId, b.userId, channel as any)
    try {
      const r = await call(a.userId, 'DELETE', `/api/sessions/${b.sessionId}`)
      expect(r.status).toBe(404)
      expect(channel.sent).toEqual([])
    } finally {
      unregisterChannel(b.sessionId)
    }
  })

  test('cloning: another account’s GitHub installation is refused', async () => {
    const { registerSupervisor } = await import('../../src/ws/supervisor-registry.ts')
    const sock = socket()
    registerSupervisor({ ws: sock as any, supervisorId: supA, userId: a.userId, apiKeyId: 'key-a', roots: ['/w'], hostname: 'host-a' })
    const r = await call(a.userId, 'POST', `/api/supervisors/${supA}/clone`, {
      installation_id: installationB, owner: 'b-org', repo: 'private', target_dir_name: 'x',
    })
    expect(r.status).toBe(404)
    expect(r.body.error).toBe('installation_not_found')
    expect(outbound).toEqual([])
    expect(sock.sent).toEqual([])
  })

  test('linking: a live installation never moves to another account, and only the operator bulk-syncs', async () => {
    const { saveGitHubInstallation } = await import('../../src/db/supervisor-dal.ts')
    expect(await saveGitHubInstallation({ installationId: installationB, userId: a.userId, accountLogin: 'x', accountType: 'User' })).toBe(false)
    expect((await call(a.userId, 'GET', '/api/github/sync')).status).toBe(403)
    const listed = await call(a.userId, 'GET', '/api/github/installations')
    expect(listed.body.installations).toEqual([])
    const synced = await call(op.userId, 'GET', '/api/github/sync')
    expect(synced.status).toBe(200)
    const [row] = await b.sql`SELECT user_id, account_login FROM github_installations WHERE id = ${installationB}`
    expect([row!.user_id, row!.account_login]).toEqual([b.userId, 'b-org'])
  })

  test('linking by redirect: only the operator can, and can take a squatted link back', async () => {
    const { signJwt } = await import('../../src/auth/jwt.ts')
    const state = (userId: string) => encodeURIComponent(signJwt({ sub: userId, role: 'install', email: '' }, 600))
    const callback = async (userId: string, id: number) => {
      const res = await app.request(`/api/github/callback?installation_id=${id}&state=${state(userId)}`, { headers: { 'x-user': userId } })
      return res.headers.get('location') ?? ''
    }
    const holder = async (id: number) => (await a.sql`SELECT user_id FROM github_installations WHERE id = ${id}`)[0]?.user_id

    const unclaimed = installationB + 1
    expect(await callback(a.userId, unclaimed)).toContain('msg=operator_only')
    expect(await holder(unclaimed)).toBeUndefined()

    const squatted = installationB + 2
    await a.sql`INSERT INTO github_installations (id, user_id, account_login, account_type)
      VALUES (${squatted}, ${a.userId}, 'unknown', 'User')`
    expect(await callback(op.userId, squatted)).toContain('github=connected')
    expect(await holder(squatted)).toBe(op.userId)

    const answering = globalThis.fetch
    globalThis.fetch = (async () => new Response('{"message":"Not Found"}', { status: 404 })) as unknown as typeof fetch
    try {
      expect(await callback(op.userId, installationB + 3)).toContain('msg=installation_lookup_failed')
    } finally {
      globalThis.fetch = answering
    }
    expect(await holder(installationB + 3)).toBeUndefined()

    const anonymous = await app.request(`/api/github/callback?installation_id=${installationB + 4}`)
    expect(anonymous.headers.get('location')).toContain('msg=no_user_context')
    expect(await holder(installationB + 4)).toBeUndefined()
  })

  test('annotation mappings: another account’s supervisor is refused', async () => {
    const { isForeignSession, isHubOperator } = await import('../../src/auth/ownership.ts')
    expect(await isForeignSession(a.userId, b.sessionId)).toBe(true)
    expect(await isForeignSession(a.userId, a.sessionId)).toBe(false)
    expect(await isForeignSession(a.userId, randomUUID())).toBe(false)
    expect([await isHubOperator(op.userId), await isHubOperator(a.userId)]).toEqual([true, false])

    // This router carries its own cookie auth, so sign in for real.
    const { createAuthSession } = await import('../../src/db/dal.ts')
    const { token } = await createAuthSession({ userId: a.userId, ttlSeconds: 600 })
    const { revanoteMappings } = await import('../../src/api/revanote-mappings.ts')
    const create = (supervisorId: string) => new Hono().route('/m', revanoteMappings).request('/m', {
      method: 'POST',
      headers: { cookie: `__Host-remo_sid=${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ hostname_pattern: 'x.example', repo_path: '/w/x', supervisor_id: supervisorId }),
    })
    expect((await create(supB)).status).toBe(404)
    expect((await create(supA)).status).toBe(201)
  })

  test('scheduled tasks: another account’s session or supervisor cannot be targeted', async () => {
    const base = { name: 't', task_type: 'dev', cron_expr: '0 0 1 1 *', timezone: 'UTC', payload: { prompt: 'p' } }
    const s = await call(a.userId, 'POST', '/api/scheduled-tasks', { ...base, target_kind: 'session', target_id: b.sessionId })
    expect([s.status, s.body.error]).toEqual([404, 'session_not_found'])
    const v = await call(a.userId, 'POST', '/api/scheduled-tasks', { ...base, target_kind: 'supervisor', target_id: supB })
    expect([v.status, v.body.error]).toEqual([404, 'supervisor_not_found'])

    const own = await call(a.userId, 'POST', '/api/scheduled-tasks', { ...base, target_kind: 'session', target_id: a.sessionId })
    expect(own.status).toBe(201)
    const moved = await call(a.userId, 'PATCH', `/api/scheduled-tasks/${own.body.id}`, { target_id: b.sessionId })
    expect([moved.status, moved.body.error]).toEqual([404, 'session_not_found'])
    await call(a.userId, 'DELETE', `/api/scheduled-tasks/${own.body.id}`)
  })

  test('dispatch: a stored foreign target resolves to nothing, online or offline', async () => {
    const { resolveTargets } = await import('../../src/scheduler/targets.ts')
    const { registerChannel, unregisterChannel } = await import('../../src/ws/registry.ts')
    const { registerSupervisor, unregisterSupervisor } = await import('../../src/ws/supervisor-registry.ts')
    // Offline: parked work is replayed when a supervisor reconnects, so it must not even resolve.
    unregisterSupervisor(supB)
    expect(await resolveTargets({ target_kind: 'supervisor', target_id: supB } as any, a.userId)).toEqual([])
    expect(await resolveTargets({ target_kind: 'supervisor', target_id: supB } as any, b.userId)).toHaveLength(1)
    const task = { target_kind: 'session', target_id: b.sessionId } as any
    expect(await resolveTargets(task, a.userId)).toEqual([])
    registerChannel(b.sessionId, b.userId, socket() as any)
    try {
      expect(await resolveTargets(task, a.userId)).toEqual([])
      expect(await resolveTargets(task, b.userId)).toHaveLength(1)
    } finally {
      unregisterChannel(b.sessionId)
    }
    registerSupervisor({ ws: socket() as any, supervisorId: supB, userId: b.userId, apiKeyId: 'key-b', roots: ['/w'], hostname: 'host-b' })
    expect(await resolveTargets({ target_kind: 'supervisor', target_id: supB } as any, a.userId)).toEqual([])
  })

  test('auto-dev inject: a task row naming another account’s session reaches nothing', async () => {
    const { injectOrchestratorPrompt } = await import('../../src/orchestrator/inject.ts')
    const { registerChannel, unregisterChannel } = await import('../../src/ws/registry.ts')
    const channel = socket()
    registerChannel(b.sessionId, b.userId, channel as any)
    const before = await messageCount(b.sessionId)
    try {
      const out = await injectOrchestratorPrompt(
        { userId: a.userId, sessionId: b.sessionId, token: 't-' + randomUUID(), prompt: 'p' } as any,
      )
      expect(out.kind).toBe('no_session')
      expect(channel.sent).toEqual([])
      expect(await messageCount(b.sessionId)).toBe(before)
    } finally {
      unregisterChannel(b.sessionId)
    }
  })

  test('deploy check: no redeploy for a non-operator, and the report never lands in a foreign session', async () => {
    const { executeDeployVerify } = await import('../../src/scheduler/post-run/deploy-verify.ts')
    const before = await messageCount(b.sessionId)
    await executeDeployVerify(
      {
        type: 'deploy_verify', on: 'success',
        config: {
          application_uuid: 'someone-elses-app', base_url: 'https://probe.invalid', routes: ['/x'],
          report_session_id: b.sessionId, health_timeout_ms: 1000, health_interval_ms: 500,
        },
      } as any,
      { userId: a.userId, runId: randomUUID(), templateVars: {} } as any,
    )
    expect(await messageCount(b.sessionId)).toBe(before)
    expect(outbound.filter((u) => u.includes('coolify.invalid'))).toEqual([])
  })

  test('hub credentials: log reads, issue filing and repo creation are operator only', async () => {
    const { sendLogCheck } = await import('../../src/scheduler/senders/coolify.ts')
    await sendLogCheck(
      { id: randomUUID(), payload: { application_uuid: 'someone-elses-app' } } as any,
      { runId: randomUUID(), taskId: randomUUID(), userId: a.userId, target: {} } as any,
    )
    const { executeGithubIssue } = await import('../../src/scheduler/post-run/github-issue.ts')
    await executeGithubIssue(
      { type: 'github_issue', on: 'failure', config: { repo_full_name: 'b-org/private' } } as any,
      { userId: a.userId, runId: randomUUID(), templateVars: {} } as any,
    )
    const { triageLogsFor } = await import('../../src/api/coolify-webhook.ts')
    expect(await triageLogsFor(a.userId, 'someone-elses-app')).toBe('[log_unavailable: operator_only]')
    expect(outbound).toEqual([])

    const r = await call(a.userId, 'POST', `/api/sessions/${a.sessionId}/create-github-repo`, { org: 'b-org' })
    expect([r.status, r.body.reason]).toEqual([403, 'operator_only'])
  })

  test('SDK setup: a non-operator cannot write env vars or redeploy an app', async () => {
    const { registerSupervisor, resolveRequest } = await import('../../src/ws/supervisor-registry.ts')
    const sock = {
      data: {} as any,
      close: () => {},
      send: (s: string) => {
        const m = JSON.parse(s)
        queueMicrotask(() => resolveRequest(supA, m.req_id, {
          ok: true,
          files: [
            { path: 'package.json', content: '{"dependencies":{"express":"4.0.0"}}' },
            { path: 'index.js', content: "const express = require('express')\nconst app = express()\n" },
          ],
        }))
      },
    }
    registerSupervisor({ ws: sock as any, supervisorId: supA, userId: a.userId, apiKeyId: 'key-a', roots: ['/w'], hostname: 'host-a' })
    await a.sql`INSERT INTO supervisor_commands (user_id, supervisor_id, kind, name, source, path)
      VALUES (${a.userId}, ${supA}, 'command', 'error_setup_probe', 'e2e', '/x'),
             (${a.userId}, ${supA}, 'command', 'error_setup_apply', 'e2e', '/x')`
    const [project] = await a.sql<{ id: string }[]>`
      INSERT INTO error_projects (user_id, name, sentry_key, session_id)
      VALUES (${a.userId}, 'p', ${randomUUID()}, ${a.sessionId}) RETURNING id`
    const r = await call(a.userId, 'POST', `/api/error-setup/${project!.id}`, {
      supervisor_id: supA, repo_path: '/w/x', coolify_app_uuid: 'someone-elses-app', redeploy: true,
    })
    expect([r.status, r.body.coolify_env_set]).toEqual([200, false])
    expect(outbound.filter((u) => u.includes('coolify.invalid'))).toEqual([])
  })

  test('annotation replies: an installation id from the webhook body is used only if the account owns it', async () => {
    const { finalizeAnnotationReply } = await import('../../src/revanote/run-lifecycle.ts')
    const insert = async (x: Harness) => {
      const [row] = await x.sql<{ id: string }[]>`
        INSERT INTO annotations (user_id, annotation_id_external, page_url, comment, callback_url, payload_raw)
        VALUES (${x.userId}, ${randomUUID()}, 'https://s.example', 'c', 'https://cb.invalid',
          ${x.sql.json({ repo_slug: 'b-org/private', repo_kind: 'github', sandbox_dir: '/nonexistent', installation_id: installationB })})
        RETURNING id`
      return row!.id
    }
    const mergeGate = await import('../../src/revanote/merge-gate.ts')
    const mergeInstallations: Array<number | undefined> = []
    const spies = [
      spyOn(mergeGate, 'defaultMergeOps').mockImplementation((o: any) => { mergeInstallations.push(o?.installationId); return {} as any }),
      spyOn(mergeGate, 'runMergeGate').mockImplementation(async () => ({}) as any),
      spyOn(mergeGate, 'applyGateToCallback').mockImplementation(((p: any) => p) as any),
    ]
    for (const x of [a, b]) {
      await finalizeAnnotationReply(
        { runId: randomUUID(), annotationId: await insert(x), userId: x.userId, sessionId: x.sessionId, startedAt: Date.now(), content: 'done' } as any,
        { verify: async () => ({ ok: false, reason: 'commit_sha_missing' }) as any },
      )
    }
    for (const s of spies) s.mockRestore()
    expect(mergeInstallations).toEqual([undefined, installationB])
  })

  test('agent socket: run, repo-job and terminal frames cannot act on another account', async () => {
    const { handleAgentMessage } = await import('../../src/ws/agent.ts')
    const { registerSupervisor, setSupervisorSessionInventory } = await import('../../src/ws/supervisor-registry.ts')
    const { registerClient, subscribeClient, unregisterClient } = await import('../../src/ws/registry.ts')
    const sock = socket({
      authenticated: true, role: 'supervisor', userId: a.userId, supervisorId: supA, apiKeyId: 'key-a',
      messageCount: 0, windowStart: Date.now(), sessionId: null,
    })
    // Same self-reported hostname as the victim's session: the host check alone passes.
    await b.sql`UPDATE sessions SET hostname = 'host-shared' WHERE id = ${b.sessionId}`
    registerSupervisor({ ws: sock as any, supervisorId: supA, userId: a.userId, apiKeyId: 'key-a', roots: ['/w'], hostname: 'host-shared' })

    const [run] = await b.sql<{ id: string }[]>`
      INSERT INTO session_runs (user_id, session_id, supervisor_id, repo_path)
      VALUES (${b.userId}, ${b.sessionId}, ${supB}, '/w/b') RETURNING id`
    await handleAgentMessage(sock as any, JSON.stringify({
      type: 'supervisor.state', state: 'idle', run_id: run!.id, last_exit: { code: 0, reason: 'done' },
    }))
    const [after] = await b.sql`SELECT ended_at FROM session_runs WHERE id = ${run!.id}`
    expect(after!.ended_at).toBeNull()

    const { enqueueCreateGithubRepoJob, getJob } = await import('../../src/lib/github-repo-job.ts')
    const { job_id } = enqueueCreateGithubRepoJob({
      user_id: b.userId, session_id: b.sessionId, local_path: '/w/b', name: 'b', visibility: 'private',
    })
    await handleAgentMessage(sock as any, JSON.stringify({
      type: 'repo_create_failed', job_id, stage: 'commit', error: 'forged-by-a',
    }))
    expect(getJob(job_id)?.error ?? null).not.toBe('forged-by-a')

    const viewer = socket()
    const client = registerClient(b.userId, viewer as any)
    subscribeClient(client, [b.sessionId])
    try {
      setSupervisorSessionInventory(supA, [{ session_id: b.sessionId, status: 'running' } as any], new Date().toISOString())
      await handleAgentMessage(sock as any, JSON.stringify({ type: 'term.data', session_id: b.sessionId, bytes: 'aGk=' }))
      expect(viewer.sent.filter((m) => m.type === 'term.data')).toEqual([])
    } finally {
      unregisterClient(client)
    }
  })

  test('browser socket: a repeated message id does not replay another account’s acknowledgement', async () => {
    const { handleClientMessage } = await import('../../src/ws/client.ts')
    const { recordSend } = await import('../../src/ws/send-dedupe.ts')
    const sock = socket({
      authenticated: true, userId: a.userId, clientEntry: { subscriptions: new Set() },
      msgCount: 0, msgWindowStart: Date.now(), authMethod: 'e2e',
      licenseStatus: 'active', licenseCheckedAt: Date.now(),
    })
    const resend = async (sessionId: string) => {
      const id = randomUUID()
      recordSend(sessionId, id, { type: 'send_ack', client_id: id, message_id: 'stored' } as any)
      sock.sent.length = 0
      await handleClientMessage(sock as any, JSON.stringify({ type: 'send_message', session_id: sessionId, id, content: 'hi' }))
      return sock.sent.map((m) => m.message_id)
    }
    expect(await resend(a.sessionId)).toEqual(['stored']) // own retry still replays
    expect(await resend(b.sessionId)).toEqual([])
  })
})
