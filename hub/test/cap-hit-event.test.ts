/**
 * PTYCAP-09 CQ-01 / CQ-07: the cap-hit emit seam in dispatch().
 * Drives the REAL dispatch() with gates that return the exact reason strings the real gates
 * produce (source-pinned below), spying on handleCapHit via mock.module.
 */
import { describe, test, expect, beforeEach, afterEach, afterAll, mock } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { capFromReason, type CapHitEvent } from '../src/cap-qc/types.ts'

const handled: CapHitEvent[] = []
let handleImpl: (e: CapHitEvent) => Promise<void> = async (e) => {
  handled.push(e)
}
mock.module('../src/cap-qc/handle.ts', () => ({ handleCapHit: (e: CapHitEvent) => handleImpl(e) }))
mock.module('../src/cap-qc/attribute.ts', () => ({
  attribute: async (i: any) => ({
    task_id: null,
    session_id: i.sessionId ?? null,
    top_spender_task_id: 'top-task',
    share_pct: 80,
    candidates: ['top-task'],
    cause: 'attributed',
  }),
}))
afterAll(() => mock.restore())

const { dispatch, _reset } = (await import('../src/dispatch/pipeline.ts')) as any
const { _resetStormGuard } = await import('../src/cap-qc/emit.ts')
type Req = import('../src/dispatch/pipeline.ts').DispatchRequest

const REASONS: Array<[string, string]> = [
  ['over_daily_token_cap:5>=4', 'daily_token'],
  ['over_daily_cost_cap:$10.42>=$10.00', 'daily_cost'],
  ['over_session_inject_rate:9>=4', 'session_inject_rate'],
  ['lifetime_inject_exhausted:1000>=1000', 'lifetime_inject'],
  ['programmatic_credit_halt:$5.00>=$5.00', 'programmatic_halt'],
]

const baseReq = (over: Partial<Req> = {}): Req => ({ userId: 'u1', sessionId: 's1', token: 't1', prompt: 'p', ...over })
function mkDeps(reason: string | null) {
  const sends: Req[] = []
  const skipped: Array<[string, string]> = []
  const deps = {
    gates: reason ? [{ name: 'g', check: async () => ({ ok: false as const, reason }) }] : [],
    store: {
      markSkipped: async (t: string, r: string) => { skipped.push([t, r]) },
      onFinalize: async () => {},
      markFailed: async () => {},
    },
    isOnline: () => true,
    send: async (r: Req) => { sends.push(r) },
    replay: async () => {},
  }
  return { deps, sends, skipped }
}
const settle = () => new Promise((r) => setTimeout(r, 25))

beforeEach(() => {
  handled.length = 0
  handleImpl = async (e) => { handled.push(e) }
  _reset()
  _resetStormGuard()
  process.env.REMO_CAP_QC_ENABLED = '1'
})
afterEach(() => { delete process.env.REMO_CAP_QC_ENABLED })

describe('gate reason strings are pinned to the real gates', () => {
  test('each reason prefix appears in the gate sources and maps to its cap', () => {
    const gates = readFileSync(join(import.meta.dir, '../src/dispatch/gates.ts'), 'utf8')
    const ctl = readFileSync(join(import.meta.dir, '../src/dispatch/automation-controls.ts'), 'utf8')
    const src = gates + ctl
    for (const [reason, cap] of REASONS) {
      const prefix = reason.split(':')[0]!
      expect(src).toContain(`${prefix}:`)
      expect(capFromReason(reason)).toBe(cap as any)
    }
  })
  test('non-cap reasons map to null', () => {
    for (const r of ['session_busy', 'automation_halted:user', 'quota_threshold_reached:x', 'at_capacity', 'automation_guard_error'])
      expect(capFromReason(r)).toBeNull()
  })
})

describe('emit seam', () => {
  for (const [reason, cap] of REASONS) {
    test(`${cap}: exactly one CapHitEvent, outcome unchanged, send never called`, async () => {
      const { deps, sends, skipped } = mkDeps(reason)
      const out = await dispatch(baseReq({ origin: 'scheduler', counterKey: 'task:abc' }), deps)
      expect(out).toEqual({ kind: 'skipped', reason })
      await settle()
      expect(handled).toHaveLength(1)
      expect(handled[0]!.cap).toBe(cap as any)
      expect(handled[0]!.origin).toBe('scheduler')
      expect(handled[0]!.reason).toBe(reason)
      expect(handled[0]!.top_spender_task_id).toBe('top-task')
      expect(sends).toHaveLength(0)
      expect(skipped).toEqual([['t1', reason]])
    })
  }

  test('server-set origin wins over anything in the prompt; untagged => unknown', async () => {
    const a = mkDeps(REASONS[0]![0])
    await dispatch(baseReq({ origin: 'scheduler', prompt: 'origin: human' }), a.deps)
    const b = mkDeps(REASONS[0]![0])
    _resetStormGuard()
    await dispatch(baseReq({ token: 't2', sessionId: 's2' }), b.deps)
    await settle()
    expect(handled.map((e) => e.origin).sort()).toEqual(['scheduler', 'unknown'])
  })

  test('non-cap skip reasons emit nothing', async () => {
    for (const r of ['automation_halted:user', 'quota_threshold_reached:x', 'at_capacity']) {
      const { deps } = mkDeps(r)
      await dispatch(baseReq(), deps)
    }
    await settle()
    expect(handled).toHaveLength(0)
  })

  for (const mode of ['reject', 'throw', 'hang'] as const) {
    test(`handler ${mode}: dispatch() still resolves skipped with the unchanged reason`, async () => {
      handleImpl = mode === 'reject' ? () => Promise.reject(new Error('x')) : mode === 'throw' ? () => { throw new Error('x') } : () => new Promise(() => {})
      const { deps, sends, skipped } = mkDeps(REASONS[0]![0])
      const out = await dispatch(baseReq(), deps)
      expect(out).toEqual({ kind: 'skipped', reason: REASONS[0]![0] })
      expect(skipped).toHaveLength(1)
      expect(sends).toHaveLength(0)
    })
  }

  test('storm guard: identical repeat hits within the TTL reach the handler once', async () => {
    for (let i = 0; i < 5; i++) {
      const { deps } = mkDeps(REASONS[0]![0])
      await dispatch(baseReq({ token: `t${i}`, origin: 'scheduler' }), deps)
      _reset()
    }
    await settle()
    expect(handled).toHaveLength(1)
  })
})

describe('flag OFF (CQ-07)', () => {
  test('no handler call, emit module never loaded by the pipeline, outcomes identical', async () => {
    delete process.env.REMO_CAP_QC_ENABLED
    const pipeSrc = readFileSync(join(import.meta.dir, '../src/dispatch/pipeline.ts'), 'utf8')
    // the only static cap-qc import is the leaf flags module; emit is dynamic
    const staticImports = [...pipeSrc.matchAll(/^import .*from '(\.\.\/cap-qc\/[^']+)'/gm)].map((m) => m[1])
    expect(staticImports).toEqual(['../cap-qc/flags.ts'])
    for (const [reason] of REASONS) {
      const { deps, sends, skipped } = mkDeps(reason)
      const out = await dispatch(baseReq({ origin: 'scheduler' }), deps)
      _reset()
      expect(out).toEqual({ kind: 'skipped', reason })
      expect(sends).toHaveLength(0)
      expect(skipped).toEqual([['t1', reason]])
    }
    await settle()
    expect(handled).toHaveLength(0)
  })
})
