import { expect, mock, test } from 'bun:test'

const fired: any[] = []
const real = await import(`../src/scheduler/post-run/dispatcher.ts?real=${Date.now()}`)
mock.module('../src/scheduler/post-run/dispatcher.ts', () => ({
  ...real,
  fireWithContext: async (args: any) => void fired.push(args),
}))

test('a fan-out run with a stopped child reports the stop, so no follow-up work starts', async () => {
  const { register, report } = await import('../src/scheduler/post-run/aggregator.ts')
  const extra = { cost_usd: null, duration_ms: null, output_snippet: null }
  register('p1', 't1', 'u1', 2)
  await report('p1', { id: 't1' } as any, { status: 'cancelled', error: 'stopped_by_owner' }, extra)
  await report('p1', { id: 't1' } as any, { status: 'failed', error: 'boom' }, extra)
  expect(fired.map((f) => f.error)).toEqual(['stopped_by_owner'])
})
