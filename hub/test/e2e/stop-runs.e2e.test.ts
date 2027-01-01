// STOP-01 on real Postgres and the real dispatch pipeline: only automated runs the stop switch covers
// are interrupted, a session a person is using is left running, the interrupted turn's late reply
// cannot finish the next run, and every stopped run is a receipt.
// Skips only when REMO_E2E_DB_URL is unset.
import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { maybeDescribe, setupHarness, teardownHarness, type Harness } from './orchestrator-harness.ts'

maybeDescribe('stop runs in progress e2e', () => {
  let h: Harness
  let pipeline: typeof import('../../src/dispatch/pipeline.ts')
  let stop: typeof import('../../src/dispatch/stop-runs.ts')
  let receipts: typeof import('../../src/db/receipts-dal.ts')
  let controls: typeof import('../../src/dispatch/automation-controls.ts')
  let insertMessage: typeof import('../../src/db/dal.ts').insertMessage

  const finalized: string[] = []
  const failed: string[] = []
  let cancels: string[] = []
  const fake = {
    isOnline: () => true,
    cancel: (id: string) => {
      cancels.push(id)
      return true
    },
  }

  async function run(token: string, opts: { machine?: boolean } = {}) {
    return pipeline.dispatch(
      { userId: h.userId, sessionId: h.sessionId, token, prompt: 'p' },
      {
        gates: opts.machine === false ? [] : [controls.automationKillSwitchGate],
        store: {
          markSkipped: async () => {},
          onFinalize: async (t) => void finalized.push(t),
          markFailed: async (t, why) => void failed.push(`${t}:${why}`),
        },
        isOnline: () => true,
        replay: async () => {},
        send: async (req) => void (await insertMessage(req.sessionId, 'user', req.prompt)),
      },
    )
  }
  const engage = () =>
    controls.engageKillSwitch({ scope: 'user', userId: h.userId, sessionId: null, reason: null, engagedBy: h.userId })
  const release = () =>
    controls.releaseKillSwitch({ scope: 'user', userId: h.userId, sessionId: null, releasedBy: h.userId })

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.REMO_E2E_DB_URL!
    h = await setupHarness()
    pipeline = await import('../../src/dispatch/pipeline.ts')
    stop = await import('../../src/dispatch/stop-runs.ts')
    receipts = await import('../../src/db/receipts-dal.ts')
    controls = await import('../../src/dispatch/automation-controls.ts')
    insertMessage = (await import('../../src/db/dal.ts')).insertMessage
  }, 60_000)

  beforeEach(async () => {
    pipeline._reset()
    stop._resetQuietSessions()
    finalized.length = 0
    failed.length = 0
    cancels = []
    await release()
    await h.sql`DELETE FROM messages WHERE session_id = ${h.sessionId}`
    await h.sql`DELETE FROM automation_stopped_runs WHERE user_id = ${h.userId}`
  })

  afterAll(async () => {
    if (!h) return
    pipeline._reset()
    // no FK to users
    await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${h.userId}`
    await h.sql`DELETE FROM automation_stopped_runs WHERE user_id = ${h.userId}`
    await teardownHarness(h)
  })

  test('nothing is listed or stopped while the switch is off', async () => {
    expect((await run('t1')).kind).toBe('dispatched')
    expect(await stop.listRunningRuns(h.userId, fake)).toEqual([])
    expect(await stop.stopRunningRuns(h.userId, fake)).toEqual({ stopped: [], left: [] })
    expect(cancels).toEqual([])
  })

  test("another account can neither see nor stop these runs", async () => {
    await run('t1')
    await engage()
    const other = crypto.randomUUID()
    // Their own switch is on too, so only ownership keeps them out.
    await controls.engageKillSwitch({ scope: 'user', userId: other, sessionId: null, reason: null, engagedBy: other })
    try {
      expect(await stop.listRunningRuns(other, fake)).toEqual([])
      expect(await stop.stopRunningRuns(other, fake)).toEqual({ stopped: [], left: [] })
      expect(cancels).toEqual([])
      expect(await stop.listRunningRuns(h.userId, fake)).toHaveLength(1)
    } finally {
      await h.sql`DELETE FROM automation_kill_switch WHERE user_id = ${other}`
    }
  })

  test('a covered run is interrupted, recorded once, and its late reply finishes nothing else', async () => {
    await run('t1')
    await run('t2') // waits behind t1
    await engage()
    expect((await stop.listRunningRuns(h.userId, fake)).map((r) => r.left)).toEqual([null])

    const out = await stop.stopRunningRuns(h.userId, fake)
    expect(out.stopped).toHaveLength(1)
    expect(cancels).toEqual([h.sessionId])
    expect(failed).toEqual([`t1:${stop.STOP_REASON}`])

    await pipeline.onSessionReply(h.sessionId, 'partial reply of the interrupted turn')
    expect(finalized).toEqual([])
    // the waiter was re-checked by the gates and refused; it never ran
    expect(pipeline.isTokenLive(h.sessionId, 't2')).toBe(false)
    expect((await stop.stopRunningRuns(h.userId, fake)).stopped).toEqual([])

    const rows = await receipts.listReceipts({ userId: h.userId, kinds: ['switch'], days: 1, limit: 50 })
    const stoppedRows = rows.filter((r) => r.status === 'run_stopped')
    expect(stoppedRows).toHaveLength(1)
    expect(stoppedRows[0]!.session_id).toBe(h.sessionId)
  })

  test('a prompt a person typed is never a candidate', async () => {
    await run('tg', { machine: false })
    await engage()
    expect(await stop.stopRunningRuns(h.userId, fake)).toEqual({ stopped: [], left: [] })
    expect(cancels).toEqual([])
  })

  test('a session a person wrote to after the run started is left running', async () => {
    await run('t1')
    await insertMessage(h.sessionId, 'user', 'my own message')
    await engage()
    const out = await stop.stopRunningRuns(h.userId, fake)
    expect(out.stopped).toEqual([])
    expect(out.left.map((r) => r.left)).toEqual(['in_use'])
    expect(cancels).toEqual([])
  })

  test('a session still answering a person when the run started is left running', async () => {
    await h.sql`INSERT INTO messages (session_id, role, content, created_at)
      VALUES (${h.sessionId}, 'user', 'mine, unanswered', now() - interval '1 minute')`
    await run('t1')
    await engage()
    expect((await stop.stopRunningRuns(h.userId, fake)).left.map((r) => r.left)).toEqual(['in_use'])
    expect(cancels).toEqual([])
  })

  const say = (role: 'user' | 'assistant', ago: string, status = 'complete') => h.sql`
    INSERT INTO messages (session_id, role, content, status, created_at)
    VALUES (${h.sessionId}, ${role}, ${ago}, ${status}, now() - ${ago}::interval)`

  async function expectLeftInUse() {
    await run('t1')
    await engage()
    expect((await stop.stopRunningRuns(h.userId, fake)).left.map((r) => r.left)).toEqual(['in_use'])
    expect(cancels).toEqual([])
  }

  test("a person's queued follow-up is not interrupted after the reply to their first message", async () => {
    await say('user', '3 minutes')
    await say('user', '2 minutes')
    await say('assistant', '1 minute')
    await expectLeftInUse()
  })

  test("a person's turn still streaming after hours is not interrupted", async () => {
    await say('user', '3 hours')
    await say('assistant', '170 minutes', 'streaming')
    await expectLeftInUse()
  })

  test('a turn a hub restart marked interrupted still counts as running', async () => {
    await say('user', '10 minutes')
    await say('assistant', '9 minutes', 'interrupted')
    await expectLeftInUse()
  })

  test('answered history does not hold a later run', async () => {
    await say('user', '20 minutes')
    await say('assistant', '19 minutes')
    await say('user', '10 minutes')
    await say('assistant', '9 minutes')
    await run('t1')
    await engage()
    expect((await stop.stopRunningRuns(h.userId, fake)).stopped).toHaveLength(1)
  })

  test('a run promoted right after the previous reply can still be stopped', async () => {
    await say('user', '3 minutes')
    await say('assistant', '1 second') // the run ahead answered just before this run's prompt
    await run('t1')
    await engage()
    expect((await stop.stopRunningRuns(h.userId, fake)).stopped).toHaveLength(1)
  })

  test("a long run's late reply does not count as the answer to a person waiting behind it", async () => {
    await say('user', '2 hours') // the long run's own prompt
    await say('user', '10 minutes') // a person, queued behind it
    await say('assistant', '1 second')
    await expectLeftInUse()
  })

  /** A status frame from the agent, as it arrived `minutesAgo` minutes ago. */
  async function status(state: 'idle' | 'thinking', minutesAgo: number) {
    const { createAgentWsData, handleAgentMessage } = await import('../../src/ws/agent.ts')
    const ws = {
      data: { ...createAgentWsData(), authenticated: true, sessionId: h.sessionId, userId: h.userId },
      send: () => 1,
    }
    setSystemTime(new Date(Date.now() - minutesAgo * 60_000))
    try {
      await handleAgentMessage(ws as any, JSON.stringify({ type: 'status', session_id: h.sessionId, state }))
    } finally {
      setSystemTime()
    }
  }

  async function quietFourHoursAgo() {
    await status('idle', 240)
    await status('thinking', 200)
  }

  test('a person queued behind a run older than an hour is not interrupted', async () => {
    await quietFourHoursAgo()
    await say('user', '3 hours') // the long run's prompt
    await say('user', '2 hours') // a person, queued behind it
    await say('assistant', '5 minutes') // the long run answers; the person's turn has no text yet
    await status('idle', 5)
    await status('thinking', 4.99) // straight on to the queued turn: not a quiet session
    await expectLeftInUse()
  })

  test('a person queued behind a long run is not interrupted when no quiet time is known', async () => {
    await say('user', '3 hours') // the long run's prompt
    await say('user', '2 hours') // a person, queued behind it
    await say('assistant', '5 minutes')
    await expectLeftInUse()
  })

  test("a queued turn that stays silent for minutes is still the person's", async () => {
    await quietFourHoursAgo()
    await say('user', '3 hours')
    await say('user', '2 hours')
    await say('assistant', '9 minutes')
    await status('idle', 9)
    await status('thinking', 0) // the next run's prompt, before the queued turn has said anything
    await expectLeftInUse()
  })

  test('repeated idle reports still add up to a quiet session', async () => {
    await quietFourHoursAgo()
    await say('user', '3 hours') // cancelled: no reply
    for (const ago of [170, 165, 160]) await status('idle', ago)
    await status('thinking', 159)
    await say('user', '10 minutes')
    await say('assistant', '9 minutes')
    await run('t1')
    await engage()
    expect((await stop.stopRunningRuns(h.userId, fake)).stopped).toHaveLength(1)
  })

  test('a cancelled turn from hours ago holds nothing once the session has gone quiet', async () => {
    await quietFourHoursAgo()
    await say('user', '3 hours') // cancelled: no reply
    await status('idle', 170)
    await status('thinking', 10)
    await say('user', '10 minutes')
    await say('assistant', '9 minutes')
    await run('t1')
    await engage()
    expect((await stop.stopRunningRuns(h.userId, fake)).stopped).toHaveLength(1)
  })

  test("a report the hub writes does not hide a person's unanswered turn", async () => {
    await say('user', '2 minutes')
    await h.sql`
      INSERT INTO messages (session_id, role, content, turn_id, created_at)
      VALUES (${h.sessionId}, 'assistant', 'report', 'report:deploy-verify:r1', now() - interval '1 minute')`
    await expectLeftInUse()
  })

  test('the slot waits for the reply that idle overtook, and only then frees', async () => {
    await run('t1')
    await pipeline.stopArmedRun({ sessionId: h.sessionId, token: 't1' }, 'stopped_by_owner', () => true)
    pipeline.onStoppedTurnIdle(h.sessionId, 50)
    expect(pipeline.isTokenLive(h.sessionId, 't1')).toBe(true)
    await pipeline.onSessionReply(h.sessionId, 'partial')
    expect(pipeline.isTokenLive(h.sessionId, 't1')).toBe(false)
    expect(finalized).toEqual([])
  })

  test('idle frees a stopped run that sends no reply, and leaves a running one alone', async () => {
    await run('t1')
    pipeline.onStoppedTurnIdle(h.sessionId, 10)
    await new Promise((r) => setTimeout(r, 50))
    expect(pipeline.isTokenLive(h.sessionId, 't1')).toBe(true)
    await pipeline.stopArmedRun({ sessionId: h.sessionId, token: 't1' }, 'stopped_by_owner', () => true)
    pipeline.onStoppedTurnIdle(h.sessionId, 10)
    await new Promise((r) => setTimeout(r, 50))
    expect(pipeline.isTokenLive(h.sessionId, 't1')).toBe(false)
  })

  test('the real route sends the cancel frame to the connected agent', async () => {
    const { Hono } = await import('hono')
    const { automationRunningApi } = await import('../../src/api/automation-running.ts')
    const registry = await import('../../src/ws/registry.ts')
    const frames: any[] = []
    registry.registerChannel(h.sessionId, h.userId, {
      readyState: 1,
      send: (raw: string) => (frames.push(JSON.parse(raw)), raw.length),
    } as any)
    try {
      await run('t1')
      await engage()
      const app = new Hono<{ Variables: { userId: string } }>()
      app.use('*', async (c, next) => (c.set('userId', h.userId), next()))
      app.route('/api/automation', automationRunningApi)
      const res = await app.request('/api/automation/running/stop', { method: 'POST' })
      expect(((await res.json()) as any).stopped).toHaveLength(1)
      expect(frames).toEqual([{ type: 'cancel', session_id: h.sessionId }])
    } finally {
      registry.unregisterChannel(h.sessionId)
    }
  })

  test('a terminal session, and one whose cancel cannot be sent, are left running', async () => {
    await run('t1')
    await engage()
    const terminal = await stop.stopRunningRuns(h.userId, { ...fake, runnerType: async () => 'pty-interactive' })
    expect(terminal.left.map((r) => r.left)).toEqual(['terminal'])
    const dropped = await stop.stopRunningRuns(h.userId, { ...fake, cancel: () => false })
    expect(dropped.left.map((r) => r.left)).toEqual(['offline'])
    expect(failed).toEqual([])
    expect(pipeline.isTokenLive(h.sessionId, 't1')).toBe(true)
  })

  test('the slot is freed when the interrupted turn never replies', async () => {
    await run('t1')
    await pipeline.stopArmedRun({ sessionId: h.sessionId, token: 't1' }, 'stopped_by_owner', () => true, 10)
    await new Promise((r) => setTimeout(r, 100))
    expect(pipeline.isTokenLive(h.sessionId, 't1')).toBe(false)
    expect(finalized).toEqual([])
  })

  /** A run that started, and stored its prompt, five minutes ago: a timeout never follows at once. */
  async function oldRun(token: string) {
    setSystemTime(new Date(Date.now() - 5 * 60_000))
    try {
      await run(token)
    } finally {
      setSystemTime()
    }
    await h.sql`UPDATE messages SET created_at = created_at - interval '5 minutes' WHERE session_id = ${h.sessionId}`
  }

  test('a timed-out turn with no reply does not read as a person using the session', async () => {
    await oldRun('t1')
    await stop.endTimedOutRun('t1', 'work_timeout', fake)
    pipeline.onStoppedTurnIdle(h.sessionId, 10)
    await new Promise((r) => setTimeout(r, 50))
    await run('t2')
    await stop.endTimedOutRun('t2', 'work_timeout', fake)
    expect(cancels).toEqual([h.sessionId, h.sessionId])
    const rows = await h.sql`SELECT 1 FROM automation_stopped_runs WHERE session_id = ${h.sessionId}`
    expect(rows).toHaveLength(0) // not an owner stop
  })

  test('back-to-back timeouts settle prompts inside the start-clock allowance', async () => {
    await run('fast-1')
    await stop.endTimedOutRun('fast-1', 'work_timeout', fake)
    await pipeline.onSessionReply(h.sessionId, 'interrupted')
    await run('fast-2')
    await stop.endTimedOutRun('fast-2', 'work_timeout', fake)
    expect(cancels).toEqual([h.sessionId, h.sessionId])
  })

  for (const kind of ['timeout', 'owner'] as const) {
    test(`${kind}: a late interrupted reply cannot answer a newer human prompt`, async () => {
      await oldRun('t1')
      if (kind === 'owner') {
        await engage()
        await stop.stopRunningRuns(h.userId, fake)
        await release()
      } else {
        await stop.endTimedOutRun('t1', 'work_timeout', fake)
      }
      await insertMessage(h.sessionId, 'user', 'mine, still queued')
      await insertMessage(h.sessionId, 'assistant', 'interrupted turn reply')
      await pipeline.onSessionReply(h.sessionId, 'interrupted turn reply')
      // Put the human prompt before the next run's clock allowance: exercise the balance,
      // rather than the independent "two user messages during this run" safeguard.
      await new Promise((r) => setTimeout(r, 2100))
      await run('t2')
      await stop.endTimedOutRun('t2', 'work_timeout', fake)
      expect(cancels).toEqual([h.sessionId])
    })
  }

  test('a person who writes after a timeout is still left alone', async () => {
    await oldRun('t1')
    await stop.endTimedOutRun('t1', 'work_timeout', fake)
    pipeline.onStoppedTurnIdle(h.sessionId, 10)
    await new Promise((r) => setTimeout(r, 50))
    await run('t2')
    await insertMessage(h.sessionId, 'user', 'my own message')
    await stop.endTimedOutRun('t2', 'work_timeout', fake)
    expect(cancels).toEqual([h.sessionId])
  })

  test('a timed-out ask is interrupted by the reaper, and a closed ask is never sent', async () => {
    const registry = await import('../../src/ws/registry.ts')
    const { insertAsk, finalizeAsk } = await import('../../src/db/ask-dal.ts')
    const { dispatchAsk } = await import('../../src/ask/dispatch.ts')
    const { reapStaleAsks } = await import('../../src/ask/reaper.ts')
    const frames: any[] = []
    registry.registerChannel(h.sessionId, h.userId, {
      readyState: 1,
      send: (raw: string) => (frames.push(JSON.parse(raw)), raw.length),
    } as any)
    const ask = async () => {
      const row = await insertAsk({
        userId: h.userId, sessionId: h.sessionId, targetSessionId: null, apiKeyId: null, question: 'q',
      })
      return { askId: row.id, userId: h.userId, apiKeyId: null, askSessionId: h.sessionId, prompt: 'p' }
    }
    try {
      expect(await dispatchAsk(await ask())).toEqual({ kind: 'dispatched' })
      await reapStaleAsks(Date.now() + 24 * 60 * 60 * 1000)
      expect(frames.map((f) => f.type)).toEqual(['user_message', 'cancel'])

      pipeline._reset()
      frames.length = 0
      const closed = await ask()
      await finalizeAsk(closed.askId, 'timeout', { reason: 'ask_timeout' })
      expect((await dispatchAsk(closed)).kind).toBe('failed')
      expect(frames).toEqual([])
      expect(pipeline.isTokenLive(h.sessionId, closed.askId)).toBe(false)

      // Closed while its prompt was being stored: a trigger stands in for the reaper landing there.
      await h.sql.unsafe(`CREATE FUNCTION close_ask() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN UPDATE session_asks SET status = 'timeout' WHERE status IN ('queued', 'dispatched'); RETURN NEW; END $$`)
      await h.sql.unsafe(`CREATE TRIGGER close_ask AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION close_ask()`)
      try {
        expect((await dispatchAsk(await ask())).kind).toBe('failed')
        expect(frames).toEqual([])
        const unsent = await h.sql`SELECT turn_id FROM messages
          WHERE session_id = ${h.sessionId} AND role = 'user' ORDER BY seq DESC LIMIT 1`
        expect(unsent[0].turn_id).toStartWith('unsent:ask:')
      } finally {
        await h.sql.unsafe('DROP TRIGGER close_ask ON messages')
        await h.sql.unsafe('DROP FUNCTION close_ask()')
      }
      // The rejected prompt is history, not a person's unanswered turn.
      await run('after-unsent')
      await stop.endTimedOutRun('after-unsent', 'work_timeout', fake)
      expect(cancels).toEqual([h.sessionId])
    } finally {
      registry.unregisterChannel(h.sessionId)
    }
  })

  test("the work reaper's own wiring interrupts the item it closes", async () => {
    const registry = await import('../../src/ws/registry.ts')
    const { reapStaleWork } = await import('../../src/work/reaper.ts')
    const frames: any[] = []
    registry.registerChannel(h.sessionId, h.userId, {
      readyState: 1,
      send: (raw: string) => (frames.push(JSON.parse(raw)), raw.length),
    } as any)
    try {
      await run('w1')
      await reapStaleWork(Date.now() + 2 * 24 * 60 * 60 * 1000, {
        loadOpenWorkRuns: (async () => [
          { id: 'w1', user_id: h.userId, session_id: h.sessionId, status: 'dispatched', created_at_ms: 0, claimed_at: null },
        ]) as any,
        finalizeWork: (async () => true) as any,
      })
      expect(frames.map((f) => f.type)).toEqual(['cancel'])
    } finally {
      registry.unregisterChannel(h.sessionId)
    }
  })
})
