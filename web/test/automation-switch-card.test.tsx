/** The automation stop switch: which rows and controls each person gets, and how errors read. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AutomationSwitchView, switchRows } from '../src/components/AutomationSwitchCard'
import { actionFailedMessage, switchErrorMessage, type SwitchState } from '../src/hooks/useAutomationSwitch'
import { HubFetchError } from '../src/lib/api'

const RUNNING: SwitchState = { env: false, global: null, user: null, sessions: [] }
const engaged = { engaged: true, engaged_at: new Date(Date.now() - 5 * 60_000).toISOString(), reason: null }
const html = (state: SwitchState | null, over: Partial<{ isAdmin: boolean; loadError: string; actionError: string }> = {}) =>
  renderToStaticMarkup(
    createElement(AutomationSwitchView, {
      state, loadError: over.loadError ?? null, actionError: over.actionError ?? null, busy: false,
      isAdmin: over.isAdmin ?? false, onStop: () => {}, onResume: () => {},
    }),
  )

describe('switchRows', () => {
  test('a member sees their account; an admin also sees all accounts', () => {
    expect(switchRows(RUNNING, false).map((r) => [r.key, r.status])).toEqual([['user', 'running']])
    expect(switchRows(RUNNING, true).map((r) => [r.key, r.target?.scope])).toEqual([['global', 'global'], ['user', 'user']])
  })

  test('a global stop is visible to a member but not theirs to resume', () => {
    const [g] = switchRows({ ...RUNNING, global: { engaged: true } }, false)
    expect(g).toMatchObject({ key: 'global', status: 'stopped', detail: 'Stopped by an admin', target: null })
  })

  test('the server setting is shown without a control', () => {
    expect(switchRows({ ...RUNNING, env: true }, true)[0]).toMatchObject({ key: 'env', status: 'stopped', target: null })
  })

  test('halted sessions can be resumed; a deleted one is left out', () => {
    const s = { ...engaged, scope: 'session' as const }
    const rows = switchRows({ ...RUNNING, sessions: [
      { ...s, session_id: 'abcdef1234', session_name: 'app', session_deleted: false },
      { ...s, session_id: 'gone', session_name: null, session_deleted: true },
    ] }, false)
    expect(rows.map((r) => r.label)).toEqual(['My account', 'app'])
    expect(rows[1].target).toEqual({ scope: 'session', sessionId: 'abcdef1234' })
  })
})

describe('AutomationSwitchView', () => {
  test('running offers stop, stopped offers resume with when and why', () => {
    expect(html(RUNNING)).toContain('aria-label="Stop automation: My account"')
    const h = html({ ...RUNNING, user: { ...engaged, reason: 'runaway loop' } })
    expect(h).toContain('aria-label="Resume automation: My account"')
    expect(h).not.toContain('aria-label="Stop automation')
    expect(h).toContain('5m ago, runaway loop')
  })

  test('an unreadable state never claims to be running, and stop stays reachable', () => {
    const h = html(null, { loadError: 'boom', isAdmin: true })
    expect(h).not.toContain('Automation running')
    expect(h).toContain('State unknown')
    expect(h).toContain('aria-label="Stop automation: My account"')
    expect(h).toContain('aria-label="Stop automation: All accounts"')
    expect(h).toContain('boom')
  })

  test('a failed action is announced', () => {
    expect(html(RUNNING, { actionError: 'nope' })).toMatch(/role="alert"[^>]*>nope/)
  })
})

test('a stale sign-in explains what to do', () => {
  expect(switchErrorMessage(new HubFetchError('re_auth_required', 401, { error: 're_auth_required' }))).toContain('Sign out, sign back in')
  expect(switchErrorMessage(new HubFetchError('forbidden', 403, { error: 'forbidden' }))).toBe('forbidden')
})

test('the hook never polls and listens for the hub event', () => {
  const src = readFileSync(join(import.meta.dir, '../src/hooks/useAutomationSwitch.ts'), 'utf8')
  expect(src).not.toMatch(/setInterval|setTimeout/)
  expect(src).toContain("'automation_switch_changed'")
  expect(src).toMatch(/\[load, connectionId\]/)
})

describe('a refused action', () => {
  test('a failed stop says automation was not stopped, a failed resume does not', () => {
    expect(actionFailedMessage('engage', new Error('Failed to fetch'))).toBe('Automation was not stopped: Failed to fetch')
    expect(actionFailedMessage('release', new Error('Failed to fetch'))).toBe('Failed to fetch')
  })

  test('an action error does not hide that the state could not be read', () => {
    const h = html(null, { actionError: 'Automation was not stopped: nope', loadError: 'boom' })
    expect(h).toContain('not stopped')
    expect(h).toContain('boom')
  })
})
