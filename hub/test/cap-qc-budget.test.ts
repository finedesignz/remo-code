/**
 * PTYCAP-09 Task 5 (D-05): the lifetime-slot wrapper in the controls module reserves under the
 * SAME key family and actor as the Phase-8 task_qc sender, without spelling a new key literal.
 * (Budget/claim cases are added in Task 6.)
 */
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createFakeSql } from './fixtures/automation-fake-sql.ts'

const fake = createFakeSql()
const { state } = fake
mock.module('../src/db/postgres.ts', () => ({ sql: fake.sql }))
const C = await import(`../src/dispatch/automation-controls.ts?t=${Date.now()}`)
afterAll(() => mock.restore())

const SRC = join(import.meta.dir, '..', 'src')
const USER = '00000000-0000-0000-0000-0000000000a1'

beforeEach(() => {
  state.ledger.length = 0
  state.statements.length = 0
  state.unknown.length = 0
  delete process.env.REMO_AUTOMATION_LIFETIME_INJECT_CAP
})

describe('reserveTaskQcSlot / releaseTaskQcSlot', () => {
  test('keys the ledger row taskqc:<userId> with actor task-qc and the run token', async () => {
    expect(await C.reserveTaskQcSlot(USER, 'run-1')).toEqual({ ok: true, count: 1 })
    const rows = state.ledger.filter((r: any) => r.kind === 'inject')
    expect(rows).toHaveLength(1)
    expect(rows[0].counter_key).toBe(`taskqc:${USER}`)
    expect(rows[0].actor).toBe('task-qc')
    expect(rows[0].token).toBe('run-1')
  })

  test('the key equals the Phase 8 sender template (string-equal, read from source)', () => {
    const sender = readFileSync(join(SRC, 'scheduler/senders/task-qc.ts'), 'utf8')
    const m = sender.match(/const counterKey = `([^`]*)`/)
    expect(m).not.toBeNull()
    const rendered = m![1]!.replace('${ctx.userId}', USER)
    expect(rendered).toBe(`taskqc:${USER}`)
  })

  test('exhausted counter => lifetime_inject_exhausted', async () => {
    process.env.REMO_AUTOMATION_LIFETIME_INJECT_CAP = '1'
    expect((await C.reserveTaskQcSlot(USER, 'a')).ok).toBe(true)
    expect(await C.reserveTaskQcSlot(USER, 'b')).toEqual({ ok: false, reason: 'lifetime_inject_exhausted:1>=1' })
  })

  test('release stamps released_at so the slot is reusable', async () => {
    process.env.REMO_AUTOMATION_LIFETIME_INJECT_CAP = '1'
    await C.reserveTaskQcSlot(USER, 'a')
    await C.releaseTaskQcSlot(USER, 'a')
    expect((await C.reserveTaskQcSlot(USER, 'b')).ok).toBe(true)
  })

  test('a different user gets a different key', async () => {
    await C.reserveTaskQcSlot('u-other', 't')
    expect(state.ledger[0].counter_key).toBe('taskqc:u-other')
  })
})

// ── Task 6: budget + claim ceiling, spend caps, kill switch, fix allowlist ────

import { claimQcRun, killSwitchHalted, spendCapExceeded } from '../src/cap-qc/budget.ts'
import { createCapQcFakeSql } from './fixtures/cap-qc-fake-sql.ts'
import { SAFE_FIXES, applyFix } from '../src/task-qc/safe-fixes.ts'

const NOW = 1_800_000_000_000
const BUDGET_ENV = ['REMO_CAP_QC_DAILY_RUNS', 'REMO_CAP_QC_DEDUPE_WINDOW_MS']

describe('daily ceiling (AR-3)', () => {
  let cq = createCapQcFakeSql()
  beforeEach(() => {
    for (const k of BUDGET_ENV) delete process.env[k]
    cq = createCapQcFakeSql()
    cq.state.now = NOW
  })
  const claim = (taskKey: string, appNow?: number) => claimQcRun({ userId: USER, cap: 'session_inject_rate', taskKey, ...(appNow ? { now: appNow } : {}) } as any, cq.sql)

  test('default 3: the 4th distinct-cause claim within 24h is refused', async () => {
    for (const t of ['a', 'b', 'c']) expect((await claim(t)).kind).toBe('claimed')
    expect(await claim('d')).toEqual({ kind: 'no_budget', reason: 'over_cap_qc_daily_runs' })
    expect(cq.state.claims).toHaveLength(3)
  })

  test('claims older than 24h do not count', async () => {
    process.env.REMO_CAP_QC_DAILY_RUNS = '1'
    expect((await claim('a')).kind).toBe('claimed')
    cq.state.now = NOW + 25 * 3_600_000
    expect((await claim('b')).kind).toBe('claimed')
  })

  test('skew: an app clock +48h ahead still counts fresh claims (budget is on the DB clock)', async () => {
    process.env.REMO_CAP_QC_DAILY_RUNS = '1'
    expect((await claim('a')).kind).toBe('claimed')
    expect(await claim('b', NOW + 48 * 3_600_000)).toEqual({ kind: 'no_budget', reason: 'over_cap_qc_daily_runs' })
    expect(cq.state.claims).toHaveLength(1)
  })

  test('the claimed result carries the DB-derived window bucket', async () => {
    const r = await claim('a')
    expect(r).toMatchObject({ kind: 'claimed', bucket: String(Math.floor(NOW / 86_400_000)) })
  })

  test.each(['abc', '0', '-1', 'Infinity', '2.5'])('DAILY_RUNS=%s fails CLOSED: the first claim is refused', async (v) => {
    process.env.REMO_CAP_QC_DAILY_RUNS = v
    expect(await claim('a')).toEqual({ kind: 'no_budget', reason: 'over_cap_qc_daily_runs' })
    expect(cq.state.claims).toHaveLength(0)
  })
})

describe('spend caps and kill switch fail closed', () => {
  test('token cap over => exceeded; cost cap over => exceeded; both under => not exceeded', async () => {
    const base = { timezone: async () => 'UTC' }
    expect(await spendCapExceeded(USER, { ...base, tokenOver: async () => true, costOver: async () => false })).toBe(true)
    expect(await spendCapExceeded(USER, { ...base, tokenOver: async () => false, costOver: async () => true })).toBe(true)
    expect(await spendCapExceeded(USER, { ...base, tokenOver: async () => false, costOver: async () => false })).toBe(false)
  })

  test('a probe error reads as exceeded', async () => {
    const boom = async (): Promise<boolean> => {
      throw new Error('db down')
    }
    expect(await spendCapExceeded(USER, { timezone: async () => 'UTC', tokenOver: boom, costOver: async () => false })).toBe(true)
    expect(await spendCapExceeded(USER, { timezone: boom as any })).toBe(true)
  })

  test('kill switch engaged => halted; clear => not; error => halted', async () => {
    expect(await killSwitchHalted(USER, { halt: async () => ({ ok: false }) })).toBe(true)
    expect(await killSwitchHalted(USER, { halt: async () => ({ ok: true }) })).toBe(false)
    expect(
      await killSwitchHalted(USER, {
        halt: async () => {
          throw new Error('x')
        },
      }),
    ).toBe(true)
  })
})

describe('no cap-raising fix exists (AR-3)', () => {
  test('SAFE_FIXES is exactly the three Phase-8 kinds', () => {
    expect([...SAFE_FIXES].sort()).toEqual(['backfill_payload_from_sibling', 'normalize_timezone', 'rebind_dead_session'])
  })

  test.each(['raise_cap', 'set_env'])('applyFix rejects %s with unlisted_fix_kind before touching the db', async (kind) => {
    let touched = false
    const db: any = new Proxy(() => (touched = true), { get: () => () => (touched = true) })
    await expect(applyFix(db, { kind } as any, {} as any)).rejects.toMatchObject({ code: 'unlisted_fix_kind' })
    expect(touched).toBe(false)
  })
})
