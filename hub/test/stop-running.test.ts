/**
 * Opt-in stop of running automated turns (Milestone GOV), on the real pipeline: only automation's own
 * turns are interrupted, the run is closed, automated waiters stay refused, people's waiters go through.
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test'

let halted = false
mock.module('../src/dispatch/automation-controls.ts', () => ({
  preSendGuard: async () => ({ ok: true, reserved: false }),
  finalHaltCheck: async () => ({ ok: true }),
  releaseInject: async () => true,
}))
const offline = new Set<string>()
const frames: Array<{ sessionId: string; frame: any }> = []
mock.module('../src/ws/registry.ts', () => ({
  getChannel: (sessionId: string) =>
    offline.has(sessionId) ? undefined : { ws: { send: (s: string) => frames.push({ sessionId, frame: JSON.parse(s) }) } },
}))

const { dispatch, getQueue, onSessionReply, KILL_SWITCH_GATE_NAME, _reset } = await import('../src/dispatch/pipeline.ts')
const { stopRunningAutomation } = await import('../src/dispatch/stop-running.ts')

const log: string[] = []
const kill = { name: KILL_SWITCH_GATE_NAME, check: async () => (halted ? { ok: false as const, reason: 'automation_halted:user' } : { ok: true as const }) }
const deps = (machine: boolean, send: () => Promise<void> = async () => {}) => ({
  gates: machine ? [kill] : [],
  store: {
    markSkipped: async (t: string, r: string) => void log.push(`skipped ${t} ${r}`),
    markFailed: async (t: string, r: string) => void log.push(`failed ${t} ${r}`),
    onFinalize: async (t: string) => void log.push(`done ${t}`),
  },
  replay: async () => {},
  isOnline: () => true,
  send: async (r: any) => {
    await send()
    log.push(`sent ${r.token}`)
  },
})
const req = (token: string, sessionId = 's1', userId = 'u1') => ({ userId, sessionId, token, prompt: 'p' })
const stop = (scope: 'global' | 'user' | 'session', sessionId?: string) => stopRunningAutomation({ scope, userId: 'u1', sessionId })

beforeEach(() => {
  _reset()
  halted = false
  offline.clear()
  frames.length = 0
  log.length = 0
})

describe('stopRunningAutomation', () => {
  test('interrupts a running automated turn and closes its run', async () => {
    await dispatch(req('a'), deps(true))
    halted = true
    expect(await stop('user')).toEqual({ stopped: 1, failed: 0 })
    expect(frames).toEqual([{ sessionId: 's1', frame: { type: 'cancel', session_id: 's1' } }])
    expect(log).toEqual(['sent a', 'failed a automation_stopped'])
    expect(getQueue().currentInFlight('s1')).toBe(null)
    // the interrupted turn's late reply finalizes nothing
    await onSessionReply('s1', 'partial')
    expect(log).toHaveLength(2)
  })

  test("never touches a person's turn", async () => {
    await dispatch(req('human'), deps(false))
    expect(await stop('global')).toEqual({ stopped: 0, failed: 0 })
    expect(frames).toEqual([])
    expect(getQueue().currentInFlight('s1')).toBe('human')
  })

  test('scope: another account and another session keep running', async () => {
    await dispatch(req('mine', 's1'), deps(true))
    await dispatch(req('mine2', 's2'), deps(true))
    await dispatch(req('theirs', 's3', 'u2'), deps(true))
    expect(await stop('session', 's2')).toEqual({ stopped: 1, failed: 0 })
    expect(frames.map((f) => f.sessionId)).toEqual(['s2'])
    expect(await stop('user')).toEqual({ stopped: 1, failed: 0 })
    expect(frames.map((f) => f.sessionId)).toEqual(['s2', 's1'])
    expect(getQueue().currentInFlight('s3')).toBe('theirs')
    expect(await stop('global')).toEqual({ stopped: 1, failed: 0 })
  })

  test("queued automation stays refused; a person's queued message goes through", async () => {
    await dispatch(req('a'), deps(true))
    await dispatch(req('b'), deps(true))
    await dispatch(req('human'), deps(false))
    halted = true
    await stop('user')
    expect(log).toEqual(['sent a', 'failed a automation_stopped', 'skipped b automation_halted:user', 'sent human'])
  })

  test('a turn whose prompt is still being sent is cancelled after it, not before', async () => {
    let finishSend = () => {}
    const sending = new Promise<void>((r) => (finishSend = r))
    const running = dispatch(req('a'), deps(true, () => sending))
    while (getQueue().currentInFlight('s1') !== 'a') await Bun.sleep(1)
    await Bun.sleep(5)
    expect(await stop('user')).toEqual({ stopped: 1, failed: 0 })
    expect(frames).toEqual([])
    finishSend()
    await running
    expect(frames).toHaveLength(1)
    expect(log).toEqual(['sent a', 'failed a automation_stopped'])
  })

  test('a session that cannot be reached is reported and keeps its slot', async () => {
    await dispatch(req('a'), deps(true))
    offline.add('s1')
    expect(await stop('user')).toEqual({ stopped: 0, failed: 1 })
    expect(log).toEqual(['sent a'])
    expect(getQueue().currentInFlight('s1')).toBe('a')
  })
})
