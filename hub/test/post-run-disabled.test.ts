/** TENANT-04: nothing fires after a run of a disabled account, including an action already on its delay. */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'

let disabled = false
mock.module('../src/db/accounts-dal', () => ({ isAccountDisabled: async () => disabled }))

let configuredActions: any[] = []
const realStDal = await import(`../src/db/scheduled-tasks-dal.ts?real=${Date.now()}`)
mock.module('../src/db/scheduled-tasks-dal.ts', () => ({
  ...realStDal,
  listActionsForTask: async () => configuredActions,
  getTaskById: async () => null,
}))

const emails: string[] = []
mock.module('../src/scheduler/post-run/email.ts', () => ({
  executeEmail: async (action: any) => { emails.push(action.config.to ?? 'owner') },
}))

const reports: string[] = []
mock.module('../src/agentautofix/reporter.ts', () => ({
  reportSelfErrorToAgentautofix: async () => { reports.push('self-error') },
  reportTriageFindingToAgentautofix: async () => { reports.push('finding') },
  scrub: (s: string) => s,
}))

const { fireWithContext } = await import('../src/scheduler/post-run/dispatcher.ts')

const args = () => ({
  task: { id: 't1', user_id: 'u1', name: 'Nightly', task_type: 'log_check', email_summary: true } as any,
  runId: 'run1', status: 'success' as const, error: null, cost_usd: null, duration_ms: null,
  output_snippet: 'ok', parentFireId: null, chainDepth: 0,
})
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('post-run actions of a disabled account', () => {
  beforeEach(() => {
    disabled = false
    configuredActions = []
    emails.length = 0
    reports.length = 0
  })
  afterAll(() => mock.restore())

  test('a run that finishes after the disable sends nothing', async () => {
    disabled = true
    await fireWithContext(args())
    await wait(10)
    expect(emails).toEqual([])
  })

  test('a failed internal triage run reports nothing', async () => {
    disabled = true
    await fireWithContext({ ...args(), task: { ...args().task, name: '__internal_triage' }, status: 'failed' as any })
    await wait(10)
    expect(reports).toEqual([])
    disabled = false
    await fireWithContext({ ...args(), task: { ...args().task, name: '__internal_triage' }, status: 'failed' as any })
    await wait(10)
    expect(reports).toEqual(['self-error'])
  })

  test('a delayed action is dropped when the account is disabled during the delay', async () => {
    configuredActions = [{ type: 'notify_email', on: 'always', delay_seconds: 1, config: { to: 'me@example.com', subject: 's', body: 'b' } }]
    await fireWithContext(args())
    disabled = true
    await wait(1200)
    expect(emails).toEqual([])
  })

  test('a delayed action still fires for an enabled account', async () => {
    configuredActions = [{ type: 'notify_email', on: 'always', delay_seconds: 1, config: { to: 'me@example.com', subject: 's', body: 'b' } }]
    await fireWithContext(args())
    await wait(1200)
    expect(emails).toEqual(['me@example.com'])
  })
})
