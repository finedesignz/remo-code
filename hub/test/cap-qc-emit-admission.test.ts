/** PTYCAP-09 QC round 1: emit.ts bounded admission (global + per-user in-flight caps). */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'

let started = 0
let active = 0
let maxActive = 0
let release: () => void = () => {}
let gate: Promise<void> = new Promise((r) => (release = r))

mock.module('../src/cap-qc/attribute.ts', () => ({
  attribute: async () => ({ task_id: 't', session_id: 's', top_spender_task_id: 't', share_pct: 50, candidates: ['t'] }),
}))
mock.module('../src/cap-qc/handle.ts', () => ({
  handleCapHit: async () => {
    started++
    active++
    maxActive = Math.max(maxActive, active)
    await gate
    active--
  },
}))
afterAll(() => mock.restore())

const { emitCapHit, _resetStormGuard, _shedCount } = await import(`../src/cap-qc/emit.ts?t=${Date.now()}`)

beforeEach(() => {
  _resetStormGuard()
  started = 0
  active = 0
  maxActive = 0
  gate = new Promise((r) => (release = r))
})

const req = (userId: string, i: number): any => ({ userId, sessionId: `s${i}`, counterKey: `k${i}` })
const reason = 'over_daily_token_cap:5>=4'

describe('emit bounded admission', () => {
  test('1000 unique-key events across many users => at most 32 handlers started', async () => {
    const all = Array.from({ length: 1000 }, (_, i) => emitCapHit(req(`u${i % 200}`, i), reason))
    await new Promise((r) => setTimeout(r, 20))
    expect(started).toBeLessThanOrEqual(32)
    expect(maxActive).toBeLessThanOrEqual(32)
    release()
    await Promise.all(all)
    expect(_shedCount()).toBeGreaterThanOrEqual(1000 - 32)
  })

  test('one user => at most 4 concurrent handlers', async () => {
    const all = Array.from({ length: 50 }, (_, i) => emitCapHit(req('solo', i), reason))
    await new Promise((r) => setTimeout(r, 20))
    expect(started).toBe(4)
    release()
    await Promise.all(all)
    expect(_shedCount()).toBe(46)
  })

  test('slots are released: after completion new events are admitted again', async () => {
    release()
    await emitCapHit(req('solo', 1), reason)
    await emitCapHit(req('solo', 2), reason)
    expect(started).toBe(2)
    expect(_shedCount()).toBe(0)
  })
})
