/**
 * PTYCAP-09 AR-1 (Task 7): a cap-hit whose origin is task_qc spawns nothing, under EVERY flag
 * combination, and escalates exactly once. Every downstream seam is a spy: the claim table,
 * the Phase-8 claim/engine, the lifetime slot, session launch and dispatch.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa'

import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createCapQcFakeSql } from './fixtures/cap-qc-fake-sql.ts'

const fake = createCapQcFakeSql()
const calls: Record<string, number> = { claimTaskQcRun: 0, runTaskQcPass: 0, reserveTaskQcSlot: 0, launchSessionForUser: 0, dispatch: 0 }
const escalations: Array<{ reason: string; origin: string }> = []

mock.module('../src/db/postgres.ts', () => ({ sql: fake.sql }))
mock.module('../src/cap-qc/escalate.ts', () => ({
  escalate: async (e: any, reason: string) => {
    escalations.push({ reason, origin: e.origin })
  },
}))
mock.module('../src/task-qc/run-claim.ts', () => ({
  claimTaskQcRun: async () => {
    calls.claimTaskQcRun!++
    return { id: 'run-1' }
  },
}))
mock.module('../src/task-qc/engine.ts', () => ({
  runTaskQcPass: async () => {
    calls.runTaskQcPass!++
    return { findings: [], applied: [], proposals: [], truncated: false }
  },
}))
mock.module('../src/dispatch/automation-controls.ts', () => ({
  reserveTaskQcSlot: async () => {
    calls.reserveTaskQcSlot!++
    return { ok: true }
  },
  releaseTaskQcSlot: async () => {},
  haltBeforeMachineSend: async () => ({ ok: true }),
}))
mock.module('../src/telegram/launch.ts', () => ({
  launchSessionForUser: async () => {
    calls.launchSessionForUser!++
  },
}))
mock.module('../src/dispatch/pipeline.ts', () => ({
  dispatch: async () => {
    calls.dispatch!++
  },
}))
afterAll(() => mock.restore())

const { handleCapHit } = await import(`../src/cap-qc/handle.ts?t=${Date.now()}`)

const ev = (over: Record<string, unknown> = {}): any => ({
  user_id: 'u1',
  cap: 'session_inject_rate',
  origin: 'task_qc',
  reason: 'over_session_inject_rate:9>=4',
  task_id: 't1',
  session_id: 's1',
  top_spender_task_id: 't1',
  share_pct: 90,
  candidates: ['t1'],
  observed_at: new Date(),
  ...over,
})

const ENV = ['REMO_CAP_QC_ENABLED', 'REMO_TASK_QC_ENABLED', 'REMO_TASK_QC_AUTOFIX', 'REMO_CAP_QC_DAILY_RUNS', 'REMO_AUTOMATION_KILL_SWITCH']
beforeEach(() => {
  for (const k of ENV) delete process.env[k]
  for (const k of Object.keys(calls)) calls[k] = 0
  escalations.length = 0
  fake.state.claims.length = 0
  fake.state.statements.length = 0
  fake.state.beginCalls = 0
})

const onOff = (name: string, on: boolean) => (on ? { [name]: '1' } : {})

describe('AR-1: task_qc-origin cap-hit', () => {
  test('full cross product: zero claims, zero runs, zero launches, zero dispatches, exactly one escalation', async () => {
    let combos = 0
    for (const capQc of [true, false])
      for (const taskQc of [true, false])
        for (const autofix of [true, false])
          for (const daily of ['0', '3', '100'])
            for (const kill of [true, false])
              for (const populated of [true, false]) {
                for (const k of ENV) delete process.env[k]
                Object.assign(process.env, onOff('REMO_CAP_QC_ENABLED', capQc), onOff('REMO_TASK_QC_ENABLED', taskQc), onOff('REMO_TASK_QC_AUTOFIX', autofix))
                process.env.REMO_CAP_QC_DAILY_RUNS = daily
                if (kill) process.env.REMO_AUTOMATION_KILL_SWITCH = 'on'
                fake.state.claims.length = 0
                if (populated) fake.state.claims.push({ user_id: 'u1', cap: 'x', task_key: 'y', window_bucket: '1', event_id: 'e', created_at: new Date() })
                for (const k of Object.keys(calls)) calls[k] = 0
                escalations.length = 0
                fake.state.statements.length = 0
                fake.state.beginCalls = 0

                await handleCapHit(ev())

                const label = JSON.stringify({ capQc, taskQc, autofix, daily, kill, populated })
                expect(fake.state.beginCalls, label).toBe(0) // claimQcRun never reached
                expect(fake.state.statements, label).toEqual([]) // no DB read at all
                expect(calls, label).toEqual({ claimTaskQcRun: 0, runTaskQcPass: 0, reserveTaskQcSlot: 0, launchSessionForUser: 0, dispatch: 0 })
                expect(escalations, label).toEqual([{ reason: 'qc_origin', origin: 'task_qc' }])
                combos++
              }
    expect(combos).toBe(2 * 2 * 2 * 3 * 2 * 2)
  })

  test('the runner own slot refusal is a task_qc-origin hit: spawns nothing, escalates once (recursion closed)', async () => {
    const { runCapQc } = await import(`../src/cap-qc/run.ts?t=${Date.now()}`)
    fake.state.tasks.push({ id: 'qc-task', user_id: 'u1', task_type: 'task_qc' })
    const finalized: any[] = []
    const reentered: any[] = []
    await runCapQc(
      { event: ev({ origin: 'scheduler' }), candidates: ['t1'], eventId: 'ev-1' },
      {
        db: fake.sql,
        claimTaskQcRun: async () => ({ id: 'run-9' }),
        reserveTaskQcSlot: async () => ({ ok: false, reason: 'lifetime_inject_exhausted:1000>=1000' }),
        finalizeRun: async (...a: any[]) => void finalized.push(a),
        handleQcOrigin: async (e: any) => {
          reentered.push(e)
          await handleCapHit(e)
        },
      },
    )
    expect(finalized[0]!.slice(0, 3)).toEqual(['run-9', 'skipped', 'lifetime_inject_exhausted:1000>=1000'])
    expect(reentered).toHaveLength(1)
    expect(reentered[0].origin).toBe('task_qc')
    expect(calls.runTaskQcPass).toBe(0)
    expect(calls.launchSessionForUser).toBe(0)
    expect(calls.dispatch).toBe(0)
    expect(escalations).toEqual([{ reason: 'qc_origin', origin: 'task_qc' }])
  })
})

describe('origin gating and early exits (no run)', () => {
  const passAll = {
    isTaskQcEnabled: () => true,
    killSwitchHalted: async () => false,
    spendCapExceeded: async () => false,
    qcPrecheck: async () => 'ok' as const,
  }
  const spies = () => {
    const s = { claim: 0, run: 0 }
    return {
      s,
      deps: {
        ...passAll,
        claimQcRun: async () => {
          s.claim++
          return { kind: 'claimed', eventId: 'e1', bucket: '1' } as const
        },
        runCapQc: async () => void s.run++,
        recordClaimed: async () => {},
      },
    }
  }

  test.each(['human', 'unknown'])('%s origin => not_eligible, zero claims/runs', async (origin) => {
    const { s, deps } = spies()
    await handleCapHit(ev({ origin }), deps)
    expect(escalations).toEqual([{ reason: 'not_eligible', origin }])
    expect(s).toEqual({ claim: 0, run: 0 })
  })

  test('REMO_CAP_QC_ENABLED with the engine off (CQ-07b) => engine_off, claimTaskQcRun/runTaskQcPass never called', async () => {
    process.env.REMO_CAP_QC_ENABLED = '1'
    delete process.env.REMO_TASK_QC_ENABLED
    await handleCapHit(ev({ origin: 'scheduler' })) // default deps: real flag read
    expect(escalations).toEqual([{ reason: 'engine_off', origin: 'scheduler' }])
    expect(calls.claimTaskQcRun).toBe(0)
    expect(calls.runTaskQcPass).toBe(0)
  })

  test('kill switch => kill_switch, spend cap => spend_cap_exceeded, no attribution => unattributed; zero runs', async () => {
    for (const [override, reason] of [
      [{ killSwitchHalted: async () => true }, 'kill_switch'],
      [{ spendCapExceeded: async () => true }, 'spend_cap_exceeded'],
    ] as const) {
      escalations.length = 0
      const { s, deps } = spies()
      await handleCapHit(ev({ origin: 'scheduler' }), { ...deps, ...override })
      expect(escalations.map((e) => e.reason)).toEqual([reason])
      expect(s).toEqual({ claim: 0, run: 0 })
    }
    escalations.length = 0
    const { s, deps } = spies()
    await handleCapHit(ev({ origin: 'scheduler', candidates: [], top_spender_task_id: null, task_id: null }), deps)
    expect(escalations.map((e) => e.reason)).toEqual(['unattributed'])
    expect(s).toEqual({ claim: 0, run: 0 })
  })

  test('claim outcomes: deduped is silent, no_budget escalates, claimed runs once scoped to the candidates', async () => {
    const run: any[] = []
    const base = { ...passAll, runCapQc: async (a: any) => void run.push(a), recordClaimed: async () => {} }
    await handleCapHit(ev({ origin: 'scheduler' }), { ...base, claimQcRun: async () => ({ kind: 'deduped' }) })
    expect(escalations).toEqual([])
    expect(run).toHaveLength(0)

    await handleCapHit(ev({ origin: 'scheduler' }), { ...base, claimQcRun: async () => ({ kind: 'no_budget', reason: 'over_cap_qc_daily_runs' }) })
    expect(escalations.map((e) => e.reason)).toEqual(['no_budget'])
    expect(run).toHaveLength(0)

    await handleCapHit(ev({ origin: 'scheduler', candidates: ['t1', 't2'] }), { ...base, claimQcRun: async () => ({ kind: 'claimed', eventId: 'e1', bucket: '1' }) })
    expect(run).toHaveLength(1)
    expect(run[0].candidates).toEqual(['t1', 't2'])
    expect(run[0].eventId).toBe('e1')
  })

  test('an unexpected throw inside the handler escalates engine_error and never rejects', async () => {
    const { deps } = spies()
    await expect(
      handleCapHit(ev({ origin: 'scheduler' }), {
        ...deps,
        claimQcRun: async () => {
          throw new Error('db down')
        },
      }),
    ).resolves.toBeUndefined()
    expect(escalations.map((e) => e.reason)).toEqual(['engine_error'])
  })
})
