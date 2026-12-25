/** Receipts feed: wording per kind, first-page merge, and the list and filter views. */
import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReceiptFilterPanel, ReceiptList } from '../src/components/ReceiptsFeed'
import { describeReceipt, mergeFirstPage, type Receipt } from '../src/lib/receipts'

const r = (o: Partial<Receipt>): Receipt => ({
  id: 'x', kind: 'turn', at: '2026-12-24T10:00:00.000001Z', subject: null, status: null, detail: null, repo: null, url: null,
  session_id: null, session_name: null, task_id: null, task_name: null, ...o,
})

describe('describeReceipt', () => {
  test('a ledger reservation is never reported as a sent turn', () => {
    expect(describeReceipt(r({ subject: 'task', task_name: 'nightly', status: 'allowed' }))).toEqual({
      title: 'Automated turn for nightly', state: 'allowed', tone: 'idle',
    })
    expect(describeReceipt(r({ subject: 'task', status: 'not_sent' }))).toEqual({
      title: 'Automated turn for a deleted task', state: 'not sent', tone: 'idle',
    })
  })
  test('outcomes keep their meaning, and unknown ones are never good', () => {
    const heal = (status: string) => describeReceipt(r({ kind: 'heal', subject: 'coolify_deploy', status })).tone
    expect(describeReceipt(r({ kind: 'heal', status: 'refused:repo_rate_bound' })).state).toBe('refused: repo rate bound')
    expect(heal('dispatched_live')).toBe('good')
    expect(heal('in_progress')).toBe('busy')
    expect(heal('refused:repo_rate_bound')).toBe('warn')
    expect(heal('failed:heal_route_error')).toBe('bad')
    expect(heal('something_new')).toBe('idle')
  })
  test('site work is good only when the site was published and passed its check', () => {
    const site = (status: string) => describeReceipt(r({ kind: 'site_work', subject: 's', status })).tone
    expect(site('published')).toBe('good')
    for (const s of ['deploy_failed', 'merge_failed', 'qc_failed', 'live_probe_failed']) expect(site(s), s).toBe('bad')
    for (const s of ['not_published', 'not_permitted']) expect(site(s), s).toBe('idle')
  })
  test('limits, checks and the switch read as sentences', () => {
    expect(describeReceipt(r({ kind: 'limit', subject: 'daily_token', status: 'deduped' })).title).toBe('Daily token limit reached')
    expect(describeReceipt(r({ kind: 'limit', subject: 'daily_token_alarm', status: '60%' })).title).toBe('Daily tokens passed 60% of the limit')
    expect(describeReceipt(r({ kind: 'limit', subject: 'lifetime', status: 'exhausted', task_name: 'n' })).title).toBe('Lifetime turn counter used up for n')
    expect(describeReceipt(r({ kind: 'task_check', subject: 'FAILING', status: 'proposed', task_name: 'n' }))).toEqual({
      title: 'n keeps failing', state: 'needs a look', tone: 'warn',
    })
    expect(describeReceipt(r({ kind: 'switch', subject: 'user', status: 'stopped' })).title).toBe('Automation stopped for your account')
  })
})

test('mergeFirstPage updates changed rows, adds new ones on top and keeps older pages', () => {
  const a = r({ id: 'a', at: '2026-12-24T10:00:00.000003Z' })
  const b = r({ id: 'b', at: '2026-12-24T10:00:00.000002Z', status: 'in_progress' })
  const c = r({ id: 'c', at: '2026-12-24T10:00:00.000001Z' })
  const merged = mergeFirstPage([b, c], [a, { ...b, status: 'done' }])
  expect(merged.map((x) => x.id)).toEqual(['a', 'b', 'c'])
  expect(merged[1]!.status).toBe('done')
})

test('the list links out safely and says why it is empty', () => {
  const html = renderToStaticMarkup(
    createElement(ReceiptList, { filtered: false, days: 30, receipts: [r({ kind: 'auto_dev', subject: 'merge', status: 'merged', url: 'https://github.com/a/b/pull/1', repo: 'github://a/b' })] }),
  )
  expect(html).toContain('rel="noopener noreferrer"')
  expect(html).toContain('a/b/pull/1')
  const empty = (filtered: boolean) => renderToStaticMarkup(createElement(ReceiptList, { filtered, days: 7, receipts: [] }))
  expect(empty(false)).toContain('No automation in the last 7 days')
  expect(empty(true)).toContain('Nothing matches this filter')
})

test('the filter shows a count for every type', () => {
  const counts = { turn: 11, auto_dev: 12, heal: 13, site_work: 14, task_check: 15, limit: 16, switch: 17 }
  const html = renderToStaticMarkup(
    createElement(ReceiptFilterPanel, { kinds: ['heal'], days: 30, counts, onKinds: () => {}, onDays: () => {} }),
  )
  for (const n of Object.values(counts)) expect(html).toContain(`>${n}<`)
  expect(html).toContain('Clear')
})
