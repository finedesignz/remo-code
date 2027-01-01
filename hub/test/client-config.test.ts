// MSESS-09: the "+" for another session stays hidden unless REMO_MSESS_UI is turned on.
import { afterAll, expect, test } from 'bun:test'

process.env.JWT_SECRET ||= 'x'.repeat(32)
process.env.DATABASE_URL ||= 'postgres://localhost:5432/placeholder'
const { clientConfig } = await import('../src/api/client-config.ts')

const saved = process.env.REMO_MSESS_UI
afterAll(() => {
  if (saved === undefined) delete process.env.REMO_MSESS_UI
  else process.env.REMO_MSESS_UI = saved
})

const flag = async () => ((await (await clientConfig.request('/')).json()) as any).multi_session_ui

test('multi_session_ui is off unless the variable is truthy', async () => {
  delete process.env.REMO_MSESS_UI
  expect(await flag()).toBe(false)
  for (const off of ['', '0', 'false', 'no', 'maybe']) {
    process.env.REMO_MSESS_UI = off
    expect(await flag()).toBe(false)
  }
  process.env.REMO_MSESS_UI = '1'
  expect(await flag()).toBe(true)
})
