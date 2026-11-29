/**
 * PTYCAP-09 CQ-06 (Task 8): one plain, ASCII-only, throttled escalation email per (user, cap),
 * with the audit ledger row. Fake sql + injected sender; the throttle upsert's real postgres
 * semantics are proven in test/e2e/cap-qc.test.ts.
 */
import { beforeEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { escalate } from '../src/cap-qc/escalate.ts'
import type { Cap, EscalationReason } from '../src/cap-qc/types.ts'
import { createCapQcFakeSql } from './fixtures/cap-qc-fake-sql.ts'

const USER = '00000000-0000-0000-0000-0000000000a1'
const T0 = 1_800_000_000_000

let fake = createCapQcFakeSql()
let sent: Array<{ to: string; subject: string; text: string; html: string }> = []
let sendOk = true
let clock = T0
const deps = () => ({
  db: fake.sql,
  now: () => clock,
  send: async (m: any) => {
    sent.push(m)
    return sendOk
  },
})
const ev = (cap: Cap, over: Record<string, unknown> = {}): any => ({
  user_id: USER,
  cap,
  origin: 'scheduler',
  reason: 'over_session_inject_rate:9>=4',
  task_id: null,
  session_id: 's1',
  top_spender_task_id: 'task-77',
  share_pct: 83.4,
  candidates: ['task-77'],
  observed_at: new Date(T0),
  ...over,
})

beforeEach(() => {
  delete process.env.REMO_CAP_QC_ESCALATION_THROTTLE_MS
  fake = createCapQcFakeSql()
  fake.state.users.push({ id: USER, email: 'owner@example.com', timezone: 'UTC' })
  sent = []
  sendOk = true
  clock = T0
})

const CAPS: Cap[] = ['daily_token', 'daily_cost', 'session_inject_rate', 'lifetime_inject', 'programmatic_halt']
const PHRASES: Record<EscalationReason, string> = {
  qc_origin: 'never audits its own blocks',
  not_eligible: 'notify-only',
  engine_off: 'switched off',
  kill_switch: 'kill switch is engaged',
  spend_cap_exceeded: 'spend cap is already exceeded',
  no_budget: 'daily limit of cap-triggered audits',
  unattributed: 'No task could be identified',
  unfixable: 'no safe automatic fix',
  no_qc_task: 'No quality audit task is set up',
  qc_busy: 'already running',
  engine_error: 'failed or could not complete',
}

describe('every reason code sends exactly one informative email', () => {
  const reasons = Object.keys(PHRASES) as EscalationReason[]
  test.each(reasons.map((r, i) => [r, CAPS[i % CAPS.length]!] as const))('%s (%s)', async (reason, cap) => {
    const unattributed = reason === 'unattributed'
    await escalate(
      ev(cap, unattributed ? { top_spender_task_id: null, share_pct: null, candidates: [] } : {}),
      reason,
      {},
      deps(),
    )
    expect(sent).toHaveLength(1)
    const m = sent[0]!
    expect(m.to).toBe('owner@example.com')
    expect(m.text).toContain(PHRASES[reason])
    expect(m.text).toContain(`cap: ${cap}`)
    expect(m.text).toContain('over_session_inject_rate:9>=4') // the gate number
    expect(m.text).toContain(unattributed ? 'cause: unattributed' : 'cause: task task-77 (83.4% of recent token use)')
    expect(m.text).toContain('what to do:')
    expect(fake.state.ledger).toHaveLength(1)
  })

  test('each reason maps to its disposition on the ledger row', async () => {
    const expected: Record<EscalationReason, string> = {
      qc_origin: 'escalated_qc_origin',
      not_eligible: 'escalated_not_eligible',
      engine_off: 'escalated_unfixable',
      kill_switch: 'escalated_kill_switch',
      spend_cap_exceeded: 'escalated_spend_cap_exceeded',
      no_budget: 'escalated_no_budget',
      unattributed: 'escalated_unfixable',
      unfixable: 'escalated_unfixable',
      no_qc_task: 'escalated_unfixable',
      qc_busy: 'escalated_unfixable',
      engine_error: 'escalated_unfixable',
    }
    for (const [i, r] of reasons.entries()) {
      fake = createCapQcFakeSql()
      fake.state.users.push({ id: USER, email: 'owner@example.com', timezone: 'UTC' })
      await escalate(ev(CAPS[i % 5]!), r, {}, deps())
      expect(fake.state.ledger[0]!.disposition, r).toBe(expected[r])
    }
  })
})

describe('storm throttle', () => {
  test('500 identical hits in the window => exactly 1 email, 1 ledger row, 1 throttle row', async () => {
    await Promise.all(Array.from({ length: 500 }, () => escalate(ev('lifetime_inject'), 'unfixable', {}, deps())))
    expect(sent).toHaveLength(1)
    expect(fake.state.ledger).toHaveLength(1)
    expect(fake.state.escalations.size).toBe(1)
  })

  test('past the window the next one sends; a different cap is independent', async () => {
    await escalate(ev('lifetime_inject'), 'unfixable', {}, deps())
    await escalate(ev('daily_cost'), 'unfixable', {}, deps())
    expect(sent).toHaveLength(2)
    clock = T0 + 3_600_001
    await escalate(ev('lifetime_inject'), 'unfixable', {}, deps())
    expect(sent).toHaveLength(3)
  })

  test('REMO_CAP_QC_ESCALATION_THROTTLE_MS widens the window', async () => {
    process.env.REMO_CAP_QC_ESCALATION_THROTTLE_MS = '10000000'
    await escalate(ev('lifetime_inject'), 'unfixable', {}, deps())
    clock = T0 + 3_600_001
    await escalate(ev('lifetime_inject'), 'unfixable', {}, deps())
    expect(sent).toHaveLength(1)
  })
})

describe('delivery behaviour', () => {
  test('subject, text and html are ASCII only even with hostile DB-derived text', async () => {
    await escalate(
      ev('daily_cost', { top_spender_task_id: 'tsk—<script>“', reason: 'over_daily_cost_cap:$10.42…>=$10.00' }),
      'unfixable',
      {},
      deps(),
    )
    const m = sent[0]!
    for (const field of [m.subject, m.text, m.html]) expect(/^[\x00-\x7F]*$/.test(field)).toBe(true)
    expect(m.html).not.toContain('<script>')
  })

  test('send failure releases the slot so the next hit sends again', async () => {
    sendOk = false
    await escalate(ev('daily_token'), 'unfixable', {}, deps())
    sendOk = true
    await escalate(ev('daily_token'), 'unfixable', {}, deps())
    expect(sent).toHaveLength(2)
  })

  test('no recipient => nothing sent, slot released, never throws', async () => {
    fake.state.users.length = 0
    await expect(escalate(ev('daily_token'), 'unfixable', {}, deps())).resolves.toBeUndefined()
    expect(sent).toHaveLength(0)
    fake.state.users.push({ id: USER, email: 'owner@example.com', timezone: 'UTC' })
    await escalate(ev('daily_token'), 'unfixable', {}, deps())
    expect(sent).toHaveLength(1)
  })

  test('a db failure never throws and sends nothing', async () => {
    fake.state.failOn = /cap_qc_escalations/
    await expect(escalate(ev('daily_token'), 'unfixable', {}, deps())).resolves.toBeUndefined()
    expect(sent).toHaveLength(0)
  })

  test('ctx.ledgerId suppresses the second ledger row but still emails', async () => {
    await escalate(ev('daily_token'), 'unfixable', { ledgerId: 'ev-1' }, deps())
    expect(fake.state.ledger).toHaveLength(0)
    expect(sent).toHaveLength(1)
  })
})

describe('source scan', () => {
  test('cap-qc never spells an inbox_id field (E4A uses from_inbox_id inside lib/email.ts)', () => {
    const dir = join(import.meta.dir, '..', 'src', 'cap-qc')
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8')).not.toContain('inbox_id')
  })
})
