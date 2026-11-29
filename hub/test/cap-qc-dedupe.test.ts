/**
 * PTYCAP-09 Task 6 (AR-2): the dedupe claim. 100 concurrent identical cap-hits => exactly one
 * claim; losers write nothing. Control-flow proof over a serializing fake; the real advisory
 * lock + PK on postgres is proven in test/e2e/cap-qc.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { claimQcRun } from '../src/cap-qc/budget.ts'
import { createCapQcFakeSql } from './fixtures/cap-qc-fake-sql.ts'

const USER = '00000000-0000-0000-0000-0000000000a1'
const NOW = 1_800_000_000_000
const KEYS = ['REMO_CAP_QC_DAILY_RUNS', 'REMO_CAP_QC_DEDUPE_WINDOW_MS']
const saved: Record<string, string | undefined> = {}

let fake = createCapQcFakeSql()
beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
  process.env.REMO_CAP_QC_DAILY_RUNS = '100'
  fake = createCapQcFakeSql()
  fake.state.now = NOW
})
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const claim = (over: Record<string, unknown> = {}) =>
  claimQcRun({ userId: USER, cap: 'session_inject_rate', taskKey: 't1', now: NOW, ...over } as any, fake.sql)

describe('claimQcRun dedupe', () => {
  test('100 concurrent identical claims => exactly 1 claimed, 99 deduped, one claim row, no other writes', async () => {
    const results = await Promise.all(Array.from({ length: 100 }, () => claim()))
    expect(results.filter((r) => r.kind === 'claimed')).toHaveLength(1)
    expect(results.filter((r) => r.kind === 'deduped')).toHaveLength(99)
    expect(fake.state.claims).toHaveLength(1)
    expect(fake.state.statements.filter((s) => s.startsWith('INSERT')).length).toBe(1)
    expect(fake.state.ledger).toHaveLength(0) // losers (and the winner here) write no ledger rows in the claim
  })

  test('the winner carries the event id that was stored on the claim row', async () => {
    const r = await claim()
    expect(r.kind).toBe('claimed')
    expect((r as any).eventId).toBe(fake.state.claims[0]!.event_id)
  })

  test('same task + different cap => second claimed', async () => {
    expect((await claim()).kind).toBe('claimed')
    expect((await claim({ cap: 'lifetime_inject' })).kind).toBe('claimed')
  })

  test('different task_key, same cap => claimed (under the ceiling)', async () => {
    expect((await claim()).kind).toBe('claimed')
    expect((await claim({ taskKey: 't2' })).kind).toBe('claimed')
  })

  test('unattributed (empty task_key) dedupes against itself', async () => {
    expect((await claim({ taskKey: '' })).kind).toBe('claimed')
    expect((await claim({ taskKey: '' })).kind).toBe('deduped')
  })

  test('window bucket rollover allows a new claim', async () => {
    process.env.REMO_CAP_QC_DEDUPE_WINDOW_MS = '60000'
    expect((await claim()).kind).toBe('claimed')
    expect((await claim()).kind).toBe('deduped')
    fake.state.now = NOW + 61_000 // the DB clock advances, not the app clock
    expect((await claim()).kind).toBe('claimed')
  })

  test('different users do not dedupe each other', async () => {
    expect((await claim()).kind).toBe('claimed')
    expect((await claim({ userId: 'u-other' })).kind).toBe('claimed')
  })

  test('claim state is read only via SQL: no module-level Set/Map in budget.ts or dal.ts', () => {
    for (const f of ['budget.ts', 'dal.ts']) {
      const text = readFileSync(join(import.meta.dir, '..', 'src', 'cap-qc', f), 'utf8')
      expect(/new (Set|Map)\s*[<(]/.test(text)).toBe(false)
    }
  })
})
