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
