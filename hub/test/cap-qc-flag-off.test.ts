/**
 * PTYCAP-09 CQ-07: with REMO_CAP_QC_ENABLED unset the trigger is invisible. The emit and
 * handle modules are mocked with factories that THROW on load, so any import of either
 * from dispatch() would surface; the dispatch() outcome for every cap reason is the same
 * object it was before the observer existed.
 */
import { describe, test, expect, afterAll, mock } from 'bun:test'

let loaded: string[] = []
mock.module('../src/cap-qc/emit.ts', () => {
  loaded.push('emit')
  throw new Error('cap-qc/emit.ts must not load when the flag is off')
})
mock.module('../src/cap-qc/handle.ts', () => {
  loaded.push('handle')
  throw new Error('cap-qc/handle.ts must not load when the flag is off')
})
afterAll(() => mock.restore())

const { dispatch, _reset } = await import('../src/dispatch/pipeline.ts')

const REASONS = [
  'over_daily_token_cap:5>=4',
  'over_daily_cost_cap:$10.42>=$10.00',
  'over_session_inject_rate:9>=4',
  'lifetime_inject_exhausted:1000>=1000',
  'programmatic_credit_halt:$5.00>=$5.00',
]

describe('flag OFF is byte-identical', () => {
  test('golden outcomes, no module load, no sends', async () => {
    delete process.env.REMO_CAP_QC_ENABLED
    for (const reason of REASONS) {
      _reset()
      const sends: unknown[] = []
      const skipped: Array<[string, string]> = []
      const out = await dispatch(
        { userId: 'u1', sessionId: 's1', token: 't1', prompt: 'p', origin: 'scheduler' },
        {
          gates: [{ name: 'g', check: async () => ({ ok: false as const, reason }) }],
          store: { markSkipped: async (t, r) => { skipped.push([t, r]) }, onFinalize: async () => {}, markFailed: async () => {} },
          isOnline: () => true,
          send: async (r) => { sends.push(r) },
          replay: async () => {},
        },
      )
      expect(out).toEqual({ kind: 'skipped', reason })
      expect(skipped).toEqual([['t1', reason]])
      expect(sends).toHaveLength(0)
    }
    await new Promise((r) => setTimeout(r, 25))
    expect(loaded).toEqual([])
  })

  test('non-truthy flag values are also OFF', async () => {
    for (const v of ['0', 'false', 'garbage', '']) {
      process.env.REMO_CAP_QC_ENABLED = v
      _reset()
      const out = await dispatch(
        { userId: 'u1', sessionId: 's1', token: 't1', prompt: 'p' },
        {
          gates: [{ name: 'g', check: async () => ({ ok: false as const, reason: REASONS[0]! }) }],
          store: null,
          isOnline: () => true,
          send: async () => {},
          replay: async () => {},
        },
      )
      expect(out).toEqual({ kind: 'skipped', reason: REASONS[0]! })
    }
    delete process.env.REMO_CAP_QC_ENABLED
    await new Promise((r) => setTimeout(r, 25))
    expect(loaded).toEqual([])
  })
})
