/** The automation run limits card: what shows, in what state, and how a refused reset reads. */
import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AutomationCountersView, counterLabel, counterStatus, VISIBLE_COUNTERS } from '../src/components/AutomationCountersCard'
import { counterErrorMessage, movesCounters, type LifetimeCounter, type LifetimeCounters } from '../src/hooks/useAutomationCounters'
import { HubFetchError } from '../src/lib/api'

const counter = (over: Partial<LifetimeCounter> = {}): LifetimeCounter => ({
  counter_key: 'task:abcdef123456', kind: 'task', name: 'Nightly build', used: 3,
  last_inject_at: new Date(Date.now() - 5 * 60_000).toISOString(), ...over,
})
const list = (counters: LifetimeCounter[], over: Partial<LifetimeCounters> = {}): LifetimeCounters => ({
  cap: 1000, total: counters.length, counters, ...over,
})
const html = (data: LifetimeCounters | null, over: Partial<{ expanded: boolean; loadError: string; actionError: string }> = {}) =>
  renderToStaticMarkup(
    createElement(AutomationCountersView, {
      data, loadError: over.loadError ?? null, actionError: over.actionError ?? null, busy: false,
      expanded: over.expanded ?? false, onToggle: () => {}, onReset: () => {},
    }),
  )

describe('counterStatus', () => {
  test('warns from 80 percent and is spent at the limit', () => {
    expect([799, 800, 999, 1000].map((n) => counterStatus(n, 1000))).toEqual(['ok', 'near', 'near', 'spent'])
  })
})

describe('counterLabel', () => {
  test('uses the name, and falls back to the key for a row that cannot be named', () => {
    expect(counterLabel(counter())).toEqual({ title: 'Nightly build', kind: 'Scheduled task' })
    expect(counterLabel(counter({ name: null }))).toEqual({ title: 'Scheduled task abcdef12', kind: null })
    expect(counterLabel(counter({ counter_key: 'taskqc:u1', kind: 'task_qc', name: null }))).toEqual({ title: 'Task checks', kind: null })
  })
})

describe('AutomationCountersView', () => {
  test('shows nothing until something is counted', () => {
    expect(html(null)).toBe('')
    expect(html(list([]))).toBe('')
  })

  test('a row has its count against the limit, its state and a labelled reset', () => {
    const h = html(list([counter({ used: 1000 })]))
    expect(h).toContain('1,000')
    expect(h).toContain('data-status="spent"')
    expect(h).toContain('Limit reached, work is refused')
    expect(h).toContain('aria-label="Reset count: Nightly build"')
    expect(h).toContain('Scheduled task, last run 5m ago')
  })

  test('keeps the list short until it is opened, and says how many counts are not listed', () => {
    const many = Array.from({ length: VISIBLE_COUNTERS + 2 }, (_, i) => counter({ counter_key: `task:t${i}`, name: `Task ${i}` }))
    const closed = html(list(many, { total: 120 }))
    expect(closed).not.toContain('Task 6')
    expect(closed).toContain('aria-label="Show all 7"')
    const open = html(list(many, { total: 120 }), { expanded: true })
    expect(open).toContain('Task 6')
    expect(open).toContain('113 lower counts are not listed.')
  })

  test('a failed read is reported, not shown as no counts', () => {
    expect(html(null, { loadError: 'boom' })).toContain('Couldn&#x27;t read the run limits: boom')
  })
})

describe('counterErrorMessage', () => {
  test('tells a stale sign-in what to do', () => {
    const e = new HubFetchError('unauthorized', 401, { error: 're_auth_required' })
    expect(counterErrorMessage(e)).toContain('sign-in from the last 15 minutes')
    expect(counterErrorMessage(new Error('nope'))).toBe('nope')
  })
})

describe('keeping the counts current', () => {
  test('re-reads when a turn finishes or the switch changes, not on other events', () => {
    expect(movesCounters({ type: 'session_status', status: 'online' })).toBe(true)
    expect(movesCounters({ type: 'automation_switch_changed' })).toBe(true)
    expect(movesCounters({ type: 'session_status', status: 'thinking' })).toBe(false)
    expect(movesCounters({ type: 'message' })).toBe(false)
  })

  test('says a reset happened even when it emptied the list', () => {
    const out = renderToStaticMarkup(
      createElement(AutomationCountersView, {
        data: list([]), loadError: null, actionError: null, note: 'Count reset.', busy: false,
        expanded: false, onToggle: () => {}, onReset: () => {},
      }),
    )
    expect(out).toContain('Count reset.')
  })
})
