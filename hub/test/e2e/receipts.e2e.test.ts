// GET /api/receipts on real Postgres: every source appears, other accounts never do, a global stop
// hides who and why, unsafe links are dropped, and paging returns each row exactly once.
// Skips only when REMO_E2E_DB_URL is unset.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

maybeDescribe('receipts e2e', () => {
  let h: Harness
  let other: Harness
  let app: Hono<any>
  let taskId: string

  const get = async (qs = '', userId = h.userId) => {
    const res = await app.request(`/api/receipts${qs}`, { headers: { 'x-user': userId } })
    return { status: res.status, body: (await res.json()) as any }
  }

  async function seed(x: Harness, tag: string): Promise<string> {
    const { sql, userId, sessionId } = x
    const [t] = await sql<{ id: string }[]>`
      INSERT INTO scheduled_tasks (user_id, session_id, name, cron_expression, prompt)
      VALUES (${userId}, ${sessionId}, ${'nightly ' + tag}, '0 0 * * *', 'p') RETURNING id`
    await sql`INSERT INTO automation_inject_ledger (user_id, session_id, counter_key, token, kind, released_at) VALUES
      (${userId}, ${sessionId}, ${'task:' + t!.id}, ${tag + '-1'}, 'inject', NULL),
      (${userId}, ${sessionId}, ${`heal:${userId}:github://acme/${tag}`}, ${tag + '-2'}, 'inject', now()),
      (${userId}, ${sessionId}, ${'task:' + t!.id}, 'page:warn:0', 'page', NULL),
      (${userId}, NULL, ${'task:' + t!.id}, ${'reset:' + tag}, 'reset', NULL)`
    await sql`INSERT INTO routine_run_log (session_id, command, outcome, pr_url, inject_token) VALUES
      (${sessionId}, 'dev', 'dispatched', NULL, ${tag + '-1'}),
      (${sessionId}, ${'merge ' + tag}, 'merged', 'https://github.com/acme/x/pull/1', NULL),
      (${sessionId}, ${'evil ' + tag}, 'merged', 'javascript:alert(1)', NULL)`
    await sql`INSERT INTO heal_events (user_id, source, repo_ident, dedupe_key, window_bucket, session_id)
      VALUES (${userId}, 'error_capture', 'github://acme/x', ${tag}, 1, ${sessionId})`
    await sql`INSERT INTO work_runs (user_id, session_id, repo_ident, site_key, request_text, prompt, nonce, status, published, live_url, source_from)
      VALUES (${userId}, ${sessionId}, 'github://acme/site', ${'site-' + tag}, 'SECRET-REQUEST', 'SECRET-PROMPT', ${tag}, 'completed', true, 'https://site.example', 'client@example.com')`
    await sql`INSERT INTO task_qc_findings (user_id, task_id, detector, disposition, evidence_sig, day)
      VALUES (${userId}, ${t!.id}, 'FAILING', 'proposed', 'sig', current_date)`
    await sql`INSERT INTO cap_hit_events (user_id, cap, origin, window_bucket, disposition)
      VALUES (${userId}, 'daily_token', 'scheduler', 'b', 'deduped')`
    await sql`INSERT INTO token_cap_alarms (user_id, local_date, pct) VALUES (${userId}, current_date, 60)`
    await sql`INSERT INTO automation_kill_switch (scope, user_id, engaged, reason, engaged_by, released_by, released_at)
      VALUES ('user', ${userId}, false, ${'why ' + tag}, ${userId}, ${userId}, now() + interval '1 second')`
    return t!.id
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    h = await setupHarness()
    other = await setupHarness()
    taskId = await seed(h, 'mine')
    await seed(other, 'theirs')
    await h.sql`INSERT INTO automation_kill_switch (scope, engaged, reason, engaged_by, released_at)
      VALUES ('global', false, 'GLOBAL-WHY', 'receipts-e2e-admin', now())`
    const { receiptsApi } = await import('../../src/api/receipts.ts')
    app = new Hono()
    app.use('*', async (c, next) => {
      c.set("userId", c.req.header("x-user") ?? "")
      await next()
    })
    app.route('/api/receipts', receiptsApi)
  }, 60_000)

  afterAll(async () => {
    if (!h) return
    // these ledgers carry no FK to users
    for (const x of [h, other]) {
      await h.sql`DELETE FROM automation_inject_ledger WHERE user_id = ${x.userId}`
      await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${x.userId}`
      await h.sql`DELETE FROM token_cap_alarms WHERE user_id = ${x.userId}`
      await h.sql`DELETE FROM work_runs WHERE user_id = ${x.userId}`
    }
    await h.sql`DELETE FROM automation_kill_switch WHERE engaged_by = 'receipts-e2e-admin'`
    await teardownHarness(other)
    await teardownHarness(h)
  })

  test('the CSV export holds the same rows as the feed, one account only, with formulas defused', async () => {
    const res = await app.request('/api/receipts/export?days=90', { headers: { 'x-user': h.userId } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="remo-receipts-\d{4}-\d\d-\d\d\.csv"$/)
    expect(res.headers.get('x-receipts-truncated')).toBeNull()
    const text = await res.text()
    const [header, ...lines] = text.trimEnd().split('\r\n')
    expect(header).toBe('at,kind,subject,status,detail,repo,url,session_name,task_name,id')
    expect(lines.length).toBe((await get('?limit=200')).body.receipts.length)
    expect(text).not.toMatch(/theirs|SECRET|GLOBAL-WHY|client@example/)
    const onlyHeal = await app.request('/api/receipts/export?kinds=heal', { headers: { 'x-user': h.userId } })
    expect((await onlyHeal.text()).trimEnd().split('\r\n')).toHaveLength(2)
    expect((await app.request('/api/receipts/export?days=3651', { headers: { 'x-user': h.userId } })).status).toBe(400)
  })

  test('one receipt per event, with names, and nothing from another account', async () => {
    const { status, body } = await get('?limit=200')
    expect(status).toBe(200)
    const by = (kind: string) => body.receipts.filter((r: any) => r.kind === kind)
    expect(by('turn').map((r: any) => [r.subject, r.status, r.repo, r.task_name]).sort()).toEqual([
      ['heal', 'not_sent', 'github://acme/mine', null],
      ['task', 'allowed', null, 'nightly mine'],
    ])
    // the run-log row of the sent turn is not repeated
    expect(by('auto_dev').map((r: any) => [r.subject, r.url]).sort()).toEqual([
      ['evil mine', null],
      ['merge mine', 'https://github.com/acme/x/pull/1'],
    ])
    expect(by('heal')[0]).toMatchObject({ subject: 'error_capture', status: 'in_progress', session_name: 'oee-harness' })
    expect(by('site_work')[0]).toMatchObject({ subject: 'site-mine', status: 'published', url: 'https://site.example' })
    expect(by('task_check')[0]).toMatchObject({ subject: 'FAILING', status: 'proposed', task_id: taskId })
    expect(by('limit').map((r: any) => `${r.subject}:${r.status}`).sort()).toEqual([
      'daily_token:deduped', 'daily_token_alarm:60%', 'lifetime:reset', 'lifetime:warn',
    ])
    expect(by('switch').filter((r: any) => r.subject === 'user').map((r: any) => [r.status, r.detail])).toEqual([
      ['resumed', null], ['stopped', 'why mine'],
    ])
    const raw = JSON.stringify(body)
    for (const leak of ['theirs', other.userId, other.sessionId, 'SECRET', 'client@example.com', 'GLOBAL-WHY', 'receipts-e2e-admin']) {
      expect(raw.includes(leak), leak).toBe(false)
    }
    expect(by('switch').some((r: any) => r.subject === 'global' && r.status === 'stopped')).toBe(true)
    for (const [k, n] of Object.entries(body.counts)) expect(by(k).length, k).toBe(n as number)
  })

  test('paging returns every row once, in order, even when many share a timestamp', async () => {
    const all = (await get('?limit=200')).body.receipts.map((r: any) => r.id)
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const { body }: any = await get(`?limit=3${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`)
      if (cursor) expect(body.counts).toBeUndefined()
      seen.push(...body.receipts.map((r: any) => r.id))
      cursor = body.next_cursor
    } while (cursor && seen.length < 100)
    expect(seen).toEqual(all)
  })

  test('site work reports what the hub saw on the site, not that the run finished', async () => {
    const set = (deploy: string | null, published: boolean) =>
      h.sql`UPDATE work_runs SET status = 'completed', deploy_status = ${deploy}, published = ${published} WHERE user_id = ${h.userId}`
    const status = async () => (await get('?kinds=site_work')).body.receipts[0].status
    for (const [deploy, published, want] of [
      ['deploy_failed', false, 'deploy_failed'],
      ['live_probe_failed', true, 'live_probe_failed'],
      ['not_permitted', false, 'not_permitted'],
      ['published', true, 'published'],
      [null, false, 'not_published'],
    ] as const) {
      await set(deploy, published)
      expect(await status()).toBe(want)
    }
  })

  test('kinds filter and window', async () => {
    const { body } = await get('?kinds=heal,site_work')
    expect(new Set(body.receipts.map((r: any) => r.kind))).toEqual(new Set(['heal', 'site_work']))
    await h.sql`UPDATE heal_events SET created_at = now() - interval '40 days' WHERE user_id = ${h.userId}`
    expect((await get('?kinds=heal')).body.receipts).toHaveLength(0)
    expect((await get('?kinds=heal&days=90')).body.receipts).toHaveLength(1)
  })

  test('bad input is a 400', async () => {
    for (const qs of ['?kinds=nope', '?kinds=', '?days=0', '?days=3651', '?limit=0', '?limit=201', '?before=x', '?before=2026-13-45T00:00:00.000000Z~a', '?before=2026-02-30T00:00:00.000000Z~a', '?before=0000-01-01T00:00:00.000000Z~a']) {
      expect((await get(qs)).status, qs).toBe(400)
    }
  })
})
