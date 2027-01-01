/**
 * A claimed one-time task refused by the stop switch in the agent sender must go back on the queue,
 * not be used up. Leaf deps are mocked (per-file bun process; mock.module is process-global).
 */
import { describe, test, expect, beforeEach, afterAll, mock } from 'bun:test'
import * as controls from '../src/dispatch/automation-controls'

const st = {
  halted: false,
  online: true,
  launch: { ok: true, supervisorId: 'sup-1', runId: 'r' } as any,
  finalized: [] as Array<{ status: string; error: string | null }>,
  rearmed: [] as string[],
}

mock.module('../src/db/postgres.ts', () => ({
  sql: async (strings: TemplateStringsArray) =>
    Array.isArray(strings) && strings.join('?').includes('automation_kill_switch') && st.halted
      ? [{ scope: 'user', engaged: true }]
      : [],
}))
mock.module('../src/ws/registry.ts', () => ({
  getChannel: () => (st.online ? { ws: { send: () => 1 } } : null),
  broadcastToSubscribers: () => {},
}))
mock.module('../src/db/scheduled-tasks-dal.ts', () => ({
  rearmOnceTask: async (id: string) => { st.rearmed.push(id); return true },
}))
mock.module('../src/scheduler/dispatcher.ts', () => ({
  finalizeRun: async (_id: string, status: string, error: string | null) => {
    st.finalized.push({ status, error })
  },
  removeRunContext: () => {},
  getRunContext: () => undefined,
}))
mock.module('../src/scheduler/context/runtime-context.ts', () => ({
  buildRuntimeContext: async () => ({}),
  renderRuntimeContextBlock: () => '',
}))
mock.module('../src/telegram/launch.ts', () => ({ launchSessionForUser: async () => st.launch }))

const { sendAgentTask } = await import('../src/scheduler/senders/agent.ts')
const { getGraceBuffer, DEFAULT_TTL_MS } = await import('../src/dispatch/grace.ts')
const { _reset } = await import('../src/dispatch/pipeline.ts')

const task = (over: Record<string, unknown> = {}): any => ({
  id: 'task-1', user_id: 'u1', name: 't', task_type: 'custom', prompt: 'do it', payload: {},
  schedule_kind: 'once', target_kind: 'session', target_id: 's1', ...over,
})
const ctx = (over: Record<string, unknown> = {}) => ({
  runId: 'run-1', taskId: 'task-1', userId: 'u1', target: { sessionId: 's1' }, isManual: true,
  onceClaimed: true, ...over,
})
const halted = () => expect(st.finalized).toEqual([{ status: 'skipped', error: 'automation_halted:user' }])

beforeEach(() => {
  st.halted = true
  st.online = true
  st.launch = { ok: true, supervisorId: 'sup-1', runId: 'r' }
  st.finalized = []
  st.rearmed = []
  _reset()
  getGraceBuffer()._reset()
  delete process.env.REMO_AUTOMATION_KILL_SWITCH
})
afterAll(() => mock.restore())

describe('sendAgentTask: a halt keeps a claimed one-time task', () => {
  test('refused by the stop switch gate', async () => {
    await sendAgentTask(task(), ctx())
    halted()
    expect(st.rearmed).toEqual(['task-1'])
  })

  test('refused at launch', async () => {
    st.online = false
    st.launch = { ok: false, reason: 'automation_halted:user' }
    await sendAgentTask(task(), ctx())
    halted()
    expect(st.rearmed).toEqual(['task-1'])
  })

  test('parked for a session that never connects while halted', async () => {
    st.online = false
    st.halted = false
    await sendAgentTask(task(), ctx())
    expect(st.finalized).toEqual([])
    st.halted = true
    expect((await controls.isAutomationHalted({ userId: 'u1', sessionId: 's1' })).halted).toBe(true)
    const realNow = Date.now
    Date.now = () => realNow() + DEFAULT_TTL_MS + 1_000
    try {
      getGraceBuffer()._sweepNow()
      await new Promise((r) => setTimeout(r, 20))
    } finally {
      Date.now = realNow
    }
    expect(st.rearmed).toEqual(['task-1'])
    expect(st.finalized).toEqual([{ status: 'skipped', error: 'target_offline' }])
  })

  for (const [name, t, c] of [
    ['a recurring task', { schedule_kind: 'cron' }, {}],
    ['a run that did not claim the task', {}, { onceClaimed: false }],
    ['a task aimed at every agent', { target_kind: 'all_agents', target_id: null }, {}],
  ] as const) {
    test(`does not re-arm ${name}`, async () => {
      await sendAgentTask(task(t), ctx(c))
      halted()
      expect(st.rearmed).toEqual([])
    })
  }
})
