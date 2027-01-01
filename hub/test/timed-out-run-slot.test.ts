/**
 * A work item or ask closed for taking too long used to keep the session's dispatch slot armed
 * forever, so every later prompt to that session queued behind a run nobody would finish.
 */
import { describe, test, expect, beforeEach } from 'bun:test'
import { _reset, dispatch, onSessionReply, onStoppedTurnIdle, lastStoppedReplyAt, type PipelineDeps } from '../src/dispatch/pipeline'
import { endTimedOutRun, type StopRunsDeps } from '../src/dispatch/stop-runs'
import { reapStaleWork } from '../src/work/reaper'
import { reapStaleAsks } from '../src/ask/reaper'

const sent: string[] = []
const finalized: Array<{ token: string; content: string }> = []
const cancelled: string[] = []

const deps = (): PipelineDeps => ({
  gates: [],
  store: {
    markSkipped: async () => {},
    onFinalize: async (token, content) => { finalized.push({ token, content }) },
    markFailed: async () => {},
    markStopped: async () => {},
  },
  isOnline: () => true,
  replay: async () => {},
  send: async (req) => { sent.push(req.token) },
})
const run = (token: string) => dispatch({ userId: 'u1', sessionId: 's1', token, prompt: token }, deps())

const stopDeps = (over: Partial<StopRunsDeps> = {}): Partial<StopRunsDeps> => ({
  runnerType: async () => 'stream-json',
  inUse: async () => false,
  isOnline: () => true,
  cancel: (sessionId) => { cancelled.push(sessionId); return true },
  ...over,
})

beforeEach(() => {
  _reset()
  sent.length = finalized.length = cancelled.length = 0
})

describe('endTimedOutRun', () => {
  test('interrupts the turn and frees the slot only when that turn ends', async () => {
    await run('a')
    await run('b')
    await endTimedOutRun('a', 'work_timeout', stopDeps())
    expect(cancelled).toEqual(['s1'])
    expect(sent).toEqual(['a']) // not yet: the interrupted turn could still reply
    await onSessionReply('s1', 'late reply for a')
    expect(sent).toEqual(['a', 'b'])
    expect(finalized).toEqual([]) // the late reply was not handed to b
    expect(lastStoppedReplyAt('s1')).toBeNumber() // stop checks must not credit it to a human
  })

  test('an interrupted turn that sends no reply frees the slot when the session reports idle', async () => {
    await run('a')
    await run('b')
    await endTimedOutRun('a', 'work_timeout', stopDeps())
    onStoppedTurnIdle('s1', 1)
    await new Promise((r) => setTimeout(r, 30))
    expect(sent).toEqual(['a', 'b'])
  })

  for (const [name, over] of [
    ['a person is using the session', { inUse: async () => true }],
    ['the session is a terminal one', { runnerType: async () => 'pty-interactive' }],
    ['the session is offline', { isOnline: () => false }],
    ['the cancel frame does not go out', { cancel: () => false }],
  ] as const) {
    test(`frees the slot at once, without an interrupt reaching anyone, when ${name}`, async () => {
      await run('a')
      await run('b')
      await endTimedOutRun('a', 'work_timeout', stopDeps(over as Partial<StopRunsDeps>))
      expect(cancelled).toEqual([])
      expect(sent).toEqual(['a', 'b'])
    })
  }

  test('a timeout invalidates a send awaiting persistence without releasing a successor early', async () => {
    let entered!: () => void
    const ready = new Promise<void>((r) => { entered = r })
    let resume!: () => void
    const pending = new Promise<void>((r) => { resume = r })
    const d = deps()
    d.send = async (req, isOpen) => {
      entered()
      await pending
      if (isOpen && !isOpen()) throw new Error('closed during send')
      sent.push(req.token)
    }
    const first = dispatch({ userId: 'u1', sessionId: 's1', token: 'a', prompt: 'a' }, d)
    await ready
    await run('b')
    await endTimedOutRun('a', 'ask_timeout', stopDeps())
    expect(sent).toEqual([])
    resume()
    expect((await first).kind).toBe('failed')
    await new Promise((r) => setTimeout(r, 0))
    expect(sent).toEqual(['b'])
    expect(cancelled).toEqual([])
  })

  test('leaves another run alone', async () => {
    await run('a')
    await run('b')
    await endTimedOutRun('b', 'work_timeout', stopDeps())
    await endTimedOutRun('gone', 'work_timeout', stopDeps())
    expect(cancelled).toEqual([])
    expect(sent).toEqual(['a'])
  })
})

describe('the reapers end the run they close', () => {
  const old = 0
  const now = 24 * 60 * 60 * 1000 * 2

  test('work reaper: only an item it actually closed', async () => {
    const ended: string[] = []
    const row = (id: string) => ({ id, user_id: 'u1', session_id: 's1', status: 'dispatched', created_at_ms: old, claimed_at: null })
    await reapStaleWork(now, {
      loadOpenWorkRuns: (async () => [row('won'), row('lost')]) as any,
      finalizeWork: (async (id: string) => id === 'won') as any,
      endRun: async (id) => { ended.push(id) },
    })
    expect(ended).toEqual(['won'])
  })

  test('ask reaper: only an ask it actually closed', async () => {
    const ended: string[] = []
    await reapStaleAsks(now, {
      loadOpenAsks: (async () => [{ id: 'won', created_at_ms: old }, { id: 'lost', created_at_ms: old }]) as any,
      finalizeAsk: (async (id: string) => id === 'won') as any,
      endRun: async (id) => { ended.push(id) },
    })
    expect(ended).toEqual(['won'])
  })
})
