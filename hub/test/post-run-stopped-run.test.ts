import { expect, test } from 'bun:test'
import { STOP_REASON } from '../src/dispatch/stop-runs.ts'
import { conditionMatches } from '../src/scheduler/post-run/dispatcher.ts'

const fires = (type: string, on: string, error: string | null) =>
  conditionMatches({ type, on } as any, { status: 'cancelled', error })

test('a run the owner stopped starts no follow-up work', () => {
  for (const type of ['chain_task', 'deploy_verify', 'github_issue', 'webhook']) {
    expect(fires(type, 'always', STOP_REASON)).toBe(false)
    expect(fires(type, 'failure', STOP_REASON)).toBe(false)
  }
})

test('the owner is still notified, and other cancelled runs behave as before', () => {
  expect(fires('notify_email', 'failure', STOP_REASON)).toBe(true)
  expect(fires('webhook', 'failure', null)).toBe(true)
})
