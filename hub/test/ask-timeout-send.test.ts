// Isolated Bun process: real ask adapter/pipeline with controlled persistence races.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test'

let status = 'dispatched'
let phase: 'insert' | 'snapshot' | 'none' = 'none'
let reads = 0
const frames: any[] = []
const tags: string[] = []
mock.module('../src/db/postgres.ts', () => ({
  sql: async (strings: TemplateStringsArray, ...values: any[]) => {
    if (strings.join('?').includes('UPDATE messages SET turn_id')) tags.push(values[0])
    return []
  },
}))
const dal = await import('../src/db/dal.ts')
mock.module('../src/db/dal.ts', () => ({
  ...dal,
  insertMessage: async () => {
    if (phase === 'insert') status = 'timeout'
    return { id: 'msg', created_at: new Date(), role: 'user' }
  },
}))
const askDal = await import('../src/db/ask-dal.ts')
mock.module('../src/db/ask-dal.ts', () => ({
  ...askDal,
  markAskDispatched: async () => {},
  finalizeAsk: async () => false,
  getAsk: async () => {
    const snapshot = { status }
    reads++
    if (phase === 'snapshot' && reads === 2) {
      status = 'timeout'
      await endTimedOutRun('ask', 'ask_timeout')
    }
    return snapshot
  },
}))
mock.module('../src/ws/registry.ts', () => ({
  getChannel: () => ({ ws: { send: (raw: string) => frames.push(JSON.parse(raw)), readyState: 1 } }),
  broadcastToSubscribers: () => {},
}))
const { dispatchAsk } = await import('../src/ask/dispatch.ts')
const { endTimedOutRun } = await import('../src/dispatch/stop-runs.ts')
const pipeline = await import('../src/dispatch/pipeline.ts')
const input = { askId: 'ask', userId: 'u', apiKeyId: null, askSessionId: 's', prompt: 'q' }

beforeEach(() => {
  pipeline._reset()
  status = 'dispatched'
  phase = 'none'
  reads = frames.length = tags.length = 0
})
afterAll(() => mock.restore())

for (const race of ['insert', 'snapshot'] as const) {
  test(`ask closed during ${race} is not sent, leaves no live slot, and tags its unsent prompt`, async () => {
    phase = race
    expect((await dispatchAsk(input)).kind).toBe('failed')
    expect(frames).toEqual([])
    expect(tags).toEqual(['unsent:ask:ask'])
    expect(pipeline.isTokenLive('s', 'ask')).toBe(false)
  })
}

test('an open ask still sends once', async () => {
  expect((await dispatchAsk(input)).kind).toBe('dispatched')
  expect(frames.map((f) => f.type)).toEqual(['user_message'])
  expect(tags).toEqual([])
})

test('an ask closed while queued is never sent on promotion', async () => {
  await pipeline.dispatch({ userId: 'u', sessionId: 's', token: 'head', prompt: 'p' }, {
    gates: [], store: null, isOnline: () => true, replay: async () => {}, send: async () => {},
  })
  expect((await dispatchAsk(input)).kind).toBe('queued')
  status = 'timeout'
  await pipeline.onSessionReply('s', 'done')
  expect(frames).toEqual([])
  expect(pipeline.isTokenLive('s', 'ask')).toBe(false)
})
