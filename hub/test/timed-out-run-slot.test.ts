/**
 * A work item or ask closed for taking too long used to keep the session's dispatch slot armed
 * forever, so every later prompt to that session queued behind a run nobody would finish.
 */
import { describe, test, expect, beforeEach } from 'bun:test'
import {
  _reset,
  dispatch,
  KILL_SWITCH_GATE_NAME,
  listArmedMachineRuns,
  noteReplyArriving,
  onSessionReply,
  onStoppedTurnIdle,
  retireOverdueRun,
  stopArmedRun,
  type PipelineDeps,
} from '../src/dispatch/pipeline'
import { reapStaleWork } from '../src/work/reaper'
import { reapStaleAsks } from '../src/ask/reaper'

const sent: string[] = []
const finalized: Array<{ token: string; content: string }> = []

const deps = (): PipelineDeps => ({
  gates: [{ name: KILL_SWITCH_GATE_NAME, check: async () => ({ ok: true }) }],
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
const wait = () => new Promise((r) => setTimeout(r, 30))

beforeEach(() => {
  _reset()
  sent.length = finalized.length = 0
})

describe('retireOverdueRun', () => {
  test('frees the slot when the turn ends, and discards its late reply', async () => {
    await run('a')
    await run('b')
    retireOverdueRun('a')
    expect(sent).toEqual(['a']) // the turn is still running
    await onSessionReply('s1', 'late reply for a')
    expect(sent).toEqual(['a', 'b'])
    expect(finalized).toEqual([]) // not recorded for a, and not handed to b
  })

  test('a turn that ends with no reply frees the slot when the session reports idle', async () => {
    await run('a')
    await run('b')
    retireOverdueRun('a')
    onStoppedTurnIdle('s1', 1)
    await wait()
    expect(sent).toEqual(['a', 'b'])
  })

  test('an idle report does not overtake a reply that is still being stored', async () => {
    await run('a')
    await run('b')
    retireOverdueRun('a')
    noteReplyArriving('s1')
    onStoppedTurnIdle('s1', 1)
    await wait()
    expect(sent).toEqual(['a'])
    await onSessionReply('s1', 'late reply for a')
    expect(sent).toEqual(['a', 'b'])
    expect(finalized).toEqual([])
  })

  test('a turn that says nothing is given up on after the grace time', async () => {
    await run('a')
    await run('b')
    retireOverdueRun('a', 1)
    await wait()
    expect(sent).toEqual(['a', 'b'])
    expect(finalized).toEqual([])
  })

  test('the owner can still stop the turn', async () => {
    await run('a')
    retireOverdueRun('a')
    const [armed] = listArmedMachineRuns('u1')
    expect(armed?.token).toBe('a')
    expect(await stopArmedRun(armed!, 'stopped_by_owner', () => true)).toBe('stopped')
  })

  test('a send still waiting on storage learns that its run was closed', async () => {
    let resume!: () => void
    const pending = new Promise<void>((r) => { resume = r })
    const d = deps()
    d.send = async (req, isOpen) => {
      await pending
      if (isOpen && !isOpen()) throw new Error('closed during send')
      sent.push(req.token)
    }
    const first = dispatch({ userId: 'u1', sessionId: 's1', token: 'a', prompt: 'a' }, d)
    await wait()
    await run('b')
    retireOverdueRun('a')
    expect(sent).toEqual([])
    resume()
    expect((await first).kind).toBe('failed')
    await wait()
    expect(sent).toEqual(['b'])
  })

  test('leaves another run alone', async () => {
    await run('a')
    await run('b')
    retireOverdueRun('b')
    retireOverdueRun('gone')
    await onSessionReply('s1', 'reply for a')
    expect(finalized).toEqual([{ token: 'a', content: 'reply for a' }])
  })
})

describe('the reapers retire the run they close', () => {
  const old = 0
  const now = 24 * 60 * 60 * 1000 * 2

  test('work reaper: only an item it actually closed', async () => {
    const ended: string[] = []
    const row = (id: string) => ({ id, user_id: 'u1', session_id: 's1', status: 'dispatched', created_at_ms: old, claimed_at: null })
    await reapStaleWork(now, {
      loadOpenWorkRuns: (async () => [row('won'), row('lost')]) as any,
      finalizeWork: (async (id: string) => id === 'won') as any,
      endRun: (id) => { ended.push(id) },
    })
    expect(ended).toEqual(['won'])
  })

  test('ask reaper: only an ask it actually closed', async () => {
    const ended: string[] = []
    await reapStaleAsks(now, {
      loadOpenAsks: (async () => [{ id: 'won', created_at_ms: old }, { id: 'lost', created_at_ms: old }]) as any,
      finalizeAsk: (async (id: string) => id === 'won') as any,
      endRun: (id) => { ended.push(id) },
    })
    expect(ended).toEqual(['won'])
  })

  // No endRun override from here: these fail if a reaper's own wiring is lost.
  test('work reaper as shipped', async () => {
    await run('w1')
    await run('next')
    await reapStaleWork(now, {
      loadOpenWorkRuns: (async () => [
        { id: 'w1', user_id: 'u1', session_id: 's1', status: 'dispatched', created_at_ms: old, claimed_at: null },
      ]) as any,
      finalizeWork: (async () => true) as any,
    })
    await onSessionReply('s1', 'late')
    expect(finalized).toEqual([])
    expect(sent).toEqual(['w1', 'next'])
  })

  test('ask reaper as shipped', async () => {
    await run('q1')
    await run('next')
    await reapStaleAsks(now, {
      loadOpenAsks: (async () => [{ id: 'q1', created_at_ms: old }]) as any,
      finalizeAsk: (async () => true) as any,
    })
    await onSessionReply('s1', 'late')
    expect(finalized).toEqual([])
    expect(sent).toEqual(['q1', 'next'])
  })
})
