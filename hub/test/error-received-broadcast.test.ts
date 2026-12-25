/**
 * Live `error_received` notifications reach the browser.
 *
 * postgres.js returns timestamptz columns as a JS Date, although `ErrorRow`
 * declares `received_at: string`. The ErrorCaptureEvent schema requires a
 * string, so a raw Date made `broadcastErrorEvent` drop the event.
 *
 * The real WS registry (and its schema check) is used on purpose: mocking
 * `broadcastErrorEvent` would hide exactly this bug.
 */
import { describe, test, expect, afterAll, mock } from 'bun:test'

const realErrorCaptureDal = await import(`../src/db/error-capture-dal.ts?bust=${Date.now()}`)
const realDal = await import(`../src/db/dal.ts?bust=${Date.now()}`)

const USER = '233c6d63-5f44-43f4-9eae-efc34a00735a'
const RECEIVED_AT = new Date('2026-12-25T03:00:00.123Z')

mock.module('../src/db/error-capture-dal.ts', () => ({
  ...realErrorCaptureDal,
  // Same shape as `INSERT ... RETURNING *` through postgres.js.
  insertError: async (projectId: string, fields: any) => ({
    id: 'err-1',
    project_id: projectId,
    ...fields,
    received_at: RECEIVED_AT,
    dispatched_at: null,
    skip_reason: null,
  }),
  findRecentErrorByFingerprint: async () => null,
  countErrorsInLastHour: async () => 1,
  countDispatchesToday: async () => 0,
  updateErrorDispatchStatus: async () => {},
}))

mock.module('../src/db/dal.ts', () => ({ ...realDal, getUserTimezone: async () => 'UTC' }))

const { registerClient, unregisterClient } = await import('../src/ws/registry.ts')
const { recordError } = await import('../src/error-capture/record.ts')

describe('error_received live notification', () => {
  afterAll(() => mock.restore())

  test('is delivered when the row timestamp is a Date', async () => {
    const frames: any[] = []
    const client = registerClient(USER, { send: (json: string) => frames.push(JSON.parse(json)) } as any)
    try {
      await recordError(
        { id: 'proj-1', user_id: USER, dedupe_window_seconds: 60, rate_limit_per_hour: 20, daily_dispatch_cap: 50 } as any,
        { fingerprint: 'fp-1', error_type: 'Error', error_value: 'boom' },
        { dispatch: false },
      )
    } finally {
      unregisterClient(client)
    }

    expect(frames).toEqual([
      {
        type: 'error_received',
        error_id: 'err-1',
        project_id: 'proj-1',
        fingerprint: 'fp-1',
        received_at: '2026-12-25T03:00:00.123Z',
      },
    ])
  })
})
