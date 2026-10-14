import { describe, test, expect } from 'bun:test'
import { attribute } from '../src/cap-qc/attribute.ts'
import type { Db } from '../src/cap-qc/dal.ts'

/** Fake postgres.js tag: records the SQL text and returns canned rows. */
function fakeDb(rows: any[] | Error) {
  const calls: string[] = []
  const db = ((strings: TemplateStringsArray, ..._v: any[]) => {
    calls.push(strings.join('?'))
    return rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows)
  }) as unknown as Db
  return { db, calls }
}
const USER = '00000000-0000-0000-0000-0000000000a1'

describe('cap-qc attribute', () => {
  test('names the top spender and shares its token percentage', async () => {
    const { db } = fakeDb([
      { task_id: 't1', session_id: 's1', tokens: '600', total: '1000' },
      { task_id: 't2', session_id: 's2', tokens: '300', total: '1000' },
      { task_id: 't3', session_id: 's3', tokens: '50', total: '1000' },
    ])
    const a = await attribute({ userId: USER, sessionId: 's1' }, { db })
    expect(a.cause).toBe('attributed')
    expect(a.top_spender_task_id).toBe('t1')
    expect(a.share_pct).toBe(60)
    expect(a.candidates).toEqual(['t1', 't2', 't3'])
  })

  test('SQL sums all four buckets, excludes qc/orchestrator/internal, drops ambiguous sessions, parameterizes', async () => {
    const { db, calls } = fakeDb([])
    await attribute({ userId: USER }, { db })
    const q = calls[0]!
    for (const col of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) expect(q).toContain(col)
    expect(q).toContain("NOT IN ('task_qc', 'orchestrator')")
    expect(q).toContain('internal')
    expect(q).toContain('b.n = 1') // ambiguous (multi-task) sessions skipped
    expect(q).toContain('LIMIT ?')
  })

  test('task:<id> counterKey wins over token share and does no DB read', async () => {
    const { db, calls } = fakeDb([{ task_id: 't9', session_id: 's9', tokens: '900', total: '1000' }])
    const a = await attribute({ userId: USER, counterKey: 'task:abc-1' }, { db })
    expect(a.top_spender_task_id).toBe('abc-1')
    expect(a.task_id).toBe('abc-1')
    expect(a.share_pct).toBeNull()
    expect(a.candidates).toEqual(['abc-1'])
    expect(calls.length).toBe(0)
  })

  test('unsafe counterKey id falls through to token attribution', async () => {
    const { db } = fakeDb([])
    const a = await attribute({ userId: USER, counterKey: 'task:x; DROP' }, { db })
    expect(a.cause).toBe('unattributed')
  })

  test('no rows => unattributed with null top spender and no candidates', async () => {
    const { db } = fakeDb([])
    const a = await attribute({ userId: USER, sessionId: 's1' }, { db })
    expect(a).toEqual({ task_id: null, session_id: 's1', top_spender_task_id: null, share_pct: null, candidates: [], cause: 'unattributed' })
  })

  test('DB throw => unattributed, never throws', async () => {
    const { db } = fakeDb(new Error('db down'))
    const a = await attribute({ userId: USER }, { db })
    expect(a.cause).toBe('unattributed')
    expect(a.candidates).toEqual([])
  })

  test('hung query is bounded by the timeout', async () => {
    const db = (() => new Promise(() => {})) as unknown as Db
    const a = await attribute({ userId: USER }, { db, timeoutMs: 20 })
    expect(a.cause).toBe('unattributed')
  })
})
