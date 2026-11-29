/**
 * PTYCAP-09 QC round 1 repairs: run.ts guarded region, pre-claim eligibility, post-claim
 * revalidation, programmatic_halt, escalation ledger disposition, compare-and-set slot release,
 * re-entry cap. Dependency-injected: no module mocks.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { beforeEach, describe, expect, test } from 'bun:test'
import { createCapQcFakeSql } from './fixtures/cap-qc-fake-sql.ts'
import { handleCapHit } from '../src/cap-qc/handle.ts'
import { runCapQc } from '../src/cap-qc/run.ts'
import { escalate } from '../src/cap-qc/escalate.ts'
import { releaseEscalationSlot, tryEscalationSlot } from '../src/cap-qc/dal.ts'

const USER = 'u1'
let fake = createCapQcFakeSql()

const ev = (over: Record<string, unknown> = {}): any => ({
  user_id: USER,
  cap: 'session_inject_rate',
  origin: 'scheduler',
  reason: 'over_session_inject_rate:9>=4',
  task_id: 't1',
  session_id: 's1',
  top_spender_task_id: 't1',
  share_pct: 90,
  candidates: ['t1'],
  observed_at: new Date(),
  ...over,
})

beforeEach(() => {
  fake = createCapQcFakeSql()
  fake.state.tasks.push({ id: 'qc-task', user_id: USER, task_type: 'task_qc' })
  fake.state.users.push({ id: USER, email: 'o@example.com', timezone: 'UTC' })
})

/** stateful single-open-run claim, like claimTaskQcRun */
function runHarness(over: Record<string, any> = {}) {
  const h = { open: false, finalized: [] as any[], released: 0, reserved: 0, passes: 0, claims: 0 }
  const deps: any = {
    db: fake.sql,
    isTaskQcEnabled: () => true,
    killSwitchHalted: async () => false,
    spendCapExceeded: async () => false,
    claimTaskQcRun: async () => {
      h.claims++
      if (h.open) return null
      h.open = true
      return { id: `run-${h.claims}` }
    },
    reserveTaskQcSlot: async () => (h.reserved++, { ok: true }),
    releaseTaskQcSlot: async () => void h.released++,
    haltBeforeMachineSend: async () => ({ ok: true }),
    runTaskQcPass: async () => (h.passes++, { findings: [], applied: [], proposals: [{ id: 'f' }], truncated: false, recorded: [] }),
    deliverDigest: async () => ({ delivered: true, shown: [] }),
    finalizeRun: async (id: string, status: string, error: string | null) => {
      h.finalized.push({ id, status, error })
      h.open = false
    },
    ...over,
  }
  return { h, deps }
}

describe('1: run.ts guarded region', () => {
  test('deliverDigest throws after the engine pass => run finalized failed, slot KEPT (work was applied), next claim succeeds', async () => {
    const { h, deps } = runHarness({
      deliverDigest: async () => {
        throw new Error('smtp down')
      },
    })
    await runCapQc({ event: ev(), candidates: ['t1'], eventId: 'e1' }, deps)
    expect(h.finalized.map((f) => f.status)).toEqual(['failed'])
    expect(h.released).toBe(0)
    expect(h.open).toBe(false)
    expect(await deps.claimTaskQcRun()).not.toBeNull()
  })

  test('reserve that never settles is bounded by the run deadline: run finalized failed, release attempted', async () => {
    const { h, deps } = runHarness({
      passTimeoutMs: () => 20,
      reserveTaskQcSlot: () => new Promise(() => {}),
    })
    await runCapQc({ event: ev(), candidates: ['t1'], eventId: 'e1' }, deps)
    expect(h.finalized.map((f) => f.status)).toEqual(['failed'])
    expect(h.released).toBe(1)
    expect(h.open).toBe(false)
  })

  test('reserve itself throwing finalizes the run failed; no slot to release', async () => {
    const { h, deps } = runHarness({
      reserveTaskQcSlot: async () => {
        throw new Error('db')
      },
    })
    await runCapQc({ event: ev(), candidates: ['t1'], eventId: 'e1' }, deps)
    expect(h.finalized.map((f) => f.status)).toEqual(['failed'])
    expect(h.released).toBe(0)
    expect(h.open).toBe(false)
  })
})

describe('5: revalidation after the claim, before the engine pass', () => {
  const DISP: Record<string, string> = {
    kill_switch: 'escalated_kill_switch',
    spend_cap_exceeded: 'escalated_spend_cap_exceeded',
    engine_off: 'escalated_unfixable',
  }
  test.each([
    ['kill switch', { killSwitchHalted: async () => true }, 'kill_switch'],
    ['spend cap', { spendCapExceeded: async () => true }, 'spend_cap_exceeded'],
    ['engine flag', { isTaskQcEnabled: () => false }, 'engine_off'],
  ])('%s flipped => slot released, run skipped, pass never called', async (_n, over, reason) => {
    const { h, deps } = runHarness(over)
    fake.state.ledger.push({ id: 'e1', user_id: USER, disposition: 'qc_enqueued' })
    await runCapQc({ event: ev(), candidates: ['t1'], eventId: 'e1' }, { ...deps, db: fake.sql, escalateDeps: { db: fake.sql, send: async () => true } })
    expect(h.passes).toBe(0)
    expect(h.released).toBe(1)
    expect(h.finalized.map((f) => f.status)).toEqual(['skipped'])
    expect(h.open).toBe(false)
    expect(fake.state.ledger.find((r) => r.id === 'e1')!.disposition).toBe(DISP[reason as string])
  })
})

describe('2: pre-claim eligibility never burns a slot', () => {
  const passAll = { isTaskQcEnabled: () => true, killSwitchHalted: async () => false, spendCapExceeded: async () => false }
  const spy = () => {
    const s = { claim: 0, run: 0 }
    return {
      s,
      deps: {
        ...passAll,
        claimQcRun: async () => (s.claim++, { kind: 'claimed', eventId: 'x', bucket: '1' } as const),
        runCapQc: async () => void s.run++,
        recordClaimed: async () => {},
      },
    }
  }

  test('qcPrecheck seam: no_qc_task / qc_busy escalate and claim nothing', async () => {
    for (const r of ['no_qc_task', 'qc_busy'] as const) {
      const { s, deps } = spy()
      await handleCapHit(ev(), { ...deps, qcPrecheck: async () => r })
      expect(s).toMatchObject({ claim: 0, run: 0 })
    }
  })

  test('default DAL precheck: disabled QC task => findQcTaskId null; open run => hasOpenQcRun true', async () => {
    const dal = await import('../src/cap-qc/dal.ts')
    expect(await dal.findQcTaskId(fake.sql, USER)).toBe('qc-task')
    fake.state.tasks[0]!.enabled = false
    expect(await dal.findQcTaskId(fake.sql, USER)).toBeNull()
    fake.state.openRuns.push('qc-task')
    expect(await dal.hasOpenQcRun(fake.sql, 'qc-task')).toBe(true)
  })

  test('programmatic_halt => spend_cap_exceeded without a claim', async () => {
    const { s, deps } = spy()
    await handleCapHit(ev({ cap: 'programmatic_halt', reason: 'programmatic_credit_halt:1' }), { ...deps, qcPrecheck: async () => 'ok' })
    expect(s).toMatchObject({ claim: 0, run: 0 })
  })
})

describe('7: re-entry cap, ledger disposition, compare-and-set release', () => {
  test('a runner slot refusal re-enters with the cap derived from the refusal reason', async () => {
    const { deps } = runHarness({
      reserveTaskQcSlot: async () => ({ ok: false, reason: 'lifetime_inject_exhausted:1000>=1000' }),
    })
    const seen: any[] = []
    await runCapQc({ event: ev(), candidates: ['t1'], eventId: 'e1' }, { ...deps, handleQcOrigin: async (e: any) => void seen.push(e) })
    expect(seen[0]).toMatchObject({ origin: 'task_qc', cap: 'lifetime_inject' })
  })

  test('escalate with ledgerId updates the existing row to the final disposition (even when throttled)', async () => {
    fake.state.ledger.push({ id: 'e1', user_id: USER, disposition: 'qc_enqueued' })
    const sent: any[] = []
    const send = async (m: any) => (sent.push(m), true)
    await escalate(ev(), 'unfixable', { ledgerId: 'e1' }, { db: fake.sql, send })
    expect(fake.state.ledger[0]!.disposition).toBe('escalated_unfixable')
    expect(fake.state.ledger).toHaveLength(1)
    fake.state.ledger[0]!.disposition = 'qc_enqueued'
    await escalate(ev(), 'engine_error', { ledgerId: 'e1' }, { db: fake.sql, send }) // throttled
    expect(sent).toHaveLength(1)
    expect(fake.state.ledger[0]!.disposition).toBe('escalated_unfixable')
  })

  test('failed-send release is compare-and-set: a newer winner is not released', async () => {
    const t1 = new Date(1_000_000)
    expect(await tryEscalationSlot(fake.sql, USER, 'daily_token', t1, new Date(0))).toBe(true)
    const t2 = new Date(1_000_000 + 7_200_000)
    expect(await tryEscalationSlot(fake.sql, USER, 'daily_token', t2, new Date(t2.getTime() - 3_600_000))).toBe(true)
    await releaseEscalationSlot(fake.sql, USER, 'daily_token', t1) // stale token
    expect(fake.state.escalations.get(`${USER}|daily_token`)!.getTime()).toBe(t2.getTime())
    await releaseEscalationSlot(fake.sql, USER, 'daily_token', t2)
    expect(fake.state.escalations.get(`${USER}|daily_token`)!.getTime()).toBe(0)
  })
})

describe('window knobs reject values that floor to zero', () => {
  test('fractional ms falls back to the default (never a zero window)', async () => {
    const f = await import('../src/cap-qc/flags.ts')
    const prev = [process.env[f.DEDUPE_WINDOW_ENV], process.env[f.ESCALATION_THROTTLE_ENV]]
    try {
      process.env[f.DEDUPE_WINDOW_ENV] = '0.5'
      process.env[f.ESCALATION_THROTTLE_ENV] = '0.5'
      expect(f.dedupeWindowMs()).toBeGreaterThan(0)
      expect(f.dedupeWindowMs()).toBe(f.dedupeWindowMs())
      expect(f.escalationThrottleMs()).toBeGreaterThanOrEqual(1)
      expect(f.dedupeWindowMs()).not.toBe(0)
    } finally {
      for (const [k, v] of [[f.DEDUPE_WINDOW_ENV, prev[0]], [f.ESCALATION_THROTTLE_ENV, prev[1]]] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})
