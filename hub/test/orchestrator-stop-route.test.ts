/**
 * fix/orchestrator-stalled-launch — POST /api/orchestrator/stop must address
 * each OPEN run by its real session_runs id (the supervisor keys runs by that
 * id; the old `orchestrator:<sessionId>` value matched nothing) and close the
 * rows as `user_stopped` so a later Start launches fresh.
 *
 * Mock-based; `mock.module` is process-global in Bun, so this file runs in
 * isolation via check-baseline (per-file).
 */
import { describe, test, expect, beforeEach, mock } from 'bun:test'
import { Hono } from 'hono'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(32)
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://localhost:5432/placeholder'

const state = {
  session: { id: 'sess-1', status: 'offline' } as any,
  openRuns: [] as Array<{ id: string; supervisor_id: string | null }>,
  sends: [] as Array<{ id: string; msg: any }>,
  ended: [] as Array<{ sessionId: string; userId: string; reason: string }>,
}

mock.module('../src/db/orchestrator-dal', () => ({
  getOrchestratorState: async () => ({ orchestrator_enabled: true, orchestrator_name: 'Orchestrator', orchestrator_custom_instructions: null }),
  updateOrchestratorState: async () => {},
  findOpenOrchestratorSession: async () => state.session,
}))
mock.module('../src/ws/supervisor-registry', () => ({
  sendToSupervisor: (id: string, msg: any) => state.sends.push({ id, msg }),
}))
mock.module('../src/db/supervisor-dal', () => ({
  listOpenRunsForSession: async () => state.openRuns,
  endOpenRunsForSession: async (sessionId: string, userId: string, reason: string) => {
    state.ended.push({ sessionId, userId, reason })
    return state.openRuns.length
  },
}))
mock.module('../src/orchestrator/auto-launch', () => ({ launchOrchestrator: async () => ({ ok: false, reason: 'disabled' }) }))
mock.module('../src/orchestrator/run-log', () => ({ listRunLog: async () => [] }))

const { orchestrator } = await import('../src/api/orchestrator.ts')
const app = new Hono()
app.use('*', async (c, next) => { c.set('userId' as any, 'u1'); await next() })
app.route('/api/orchestrator', orchestrator)

beforeEach(() => {
  state.session = { id: 'sess-1', status: 'offline' }
  state.openRuns = []
  state.sends.length = 0
  state.ended.length = 0
})

describe('POST /api/orchestrator/stop', () => {
  test('stops each open run by its real id on its own supervisor, then closes rows as user_stopped', async () => {
    state.openRuns = [{ id: 'run-a', supervisor_id: 'sup-1' }, { id: 'run-b', supervisor_id: 'sup-2' }]
    const res = await app.request('/api/orchestrator/stop', { method: 'POST' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, runs_stopped: 2 })
    expect(state.sends.map((s) => [s.id, s.msg.type, s.msg.run_id])).toEqual([
      ['sup-1', 'session.stop', 'run-a'],
      ['sup-2', 'session.stop', 'run-b'],
    ])
    expect(state.sends.some((s) => String(s.msg.run_id).startsWith('orchestrator:'))).toBe(false)
    expect(state.ended).toEqual([{ sessionId: 'sess-1', userId: 'u1', reason: 'user_stopped' }])
  })

  test('no orchestrator session → no_session, nothing sent', async () => {
    state.session = null
    const res = await app.request('/api/orchestrator/stop', { method: 'POST' })
    expect(await res.json()).toEqual({ ok: true, no_session: true })
    expect(state.sends.length).toBe(0)
    expect(state.ended.length).toBe(0)
  })
})
