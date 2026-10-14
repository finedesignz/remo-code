// PTYCAP-09 escalation (CQ-06, D-10). One throttled, plain-text-safe email per (user, cap) per
// window, plus the audit ledger row. Never throws. ASCII only (rule 7b): fixed templates, and
// every DB-derived value passes safeText and is HTML-escaped.
import { randomUUID } from 'node:crypto'
import { escalationThrottleMs, dedupeWindowMs, windowBucket } from './flags.ts'
import { defaultDb, insertLedger, releaseEscalationSlot, setLedgerDisposition, tryEscalationSlot, userEmailAndTz, type Db } from './dal.ts'
import { DISPOSITION_FOR_REASON, type Cap, type CapHitEvent, type EscalationReason } from './types.ts'
import { safeText } from '../task-qc/types.ts'

export interface EscalateCtx {
  /** ledger row that already records this decision (no second row is written) */
  ledgerId?: string
}

export interface EscalateDeps {
  db?: Db
  send?: (m: { to: string; subject: string; text: string; html: string }) => Promise<boolean>
  now?: () => number
}

const REASON_WORDS: Readonly<Record<EscalationReason, string>> = {
  qc_origin: 'The block came from the quality audit itself, so no new audit was started (it never audits its own blocks).',
  not_eligible: 'The block came from a source that is notify-only (a person at the terminal or an untagged caller), so no audit was started.',
  engine_off: 'The task quality audit is switched off, so no audit was started.',
  kill_switch: 'The automation kill switch is engaged, so no audit was started.',
  spend_cap_exceeded: 'A daily spend cap is already exceeded, so no audit was started.',
  no_budget: 'The daily limit of cap-triggered audits was already used, so no audit was started.',
  unattributed: 'No task could be identified as the cause, so no audit was started.',
  unfixable: 'The quality audit ran or was considered, but found no safe automatic fix for the cause.',
  no_qc_task: 'No quality audit task is set up for this account, so no audit was started.',
  qc_busy: 'A quality audit was already running, so a second one was not started.',
  engine_error: 'The quality audit failed or could not complete.',
}

const REMEDIATION: Readonly<Record<Cap, string>> = {
  daily_token: 'Review the heaviest tasks and the daily token cap (REMO_ORCHESTRATOR_DAILY_TOKEN_CAP). Disable or slow the task that uses the most tokens.',
  daily_cost: 'Review the daily cost cap in your Usage settings and disable or slow the most expensive task.',
  session_inject_rate: 'A session was injected too often. Review its schedule or auto-nudge settings (REMO_ORCHESTRATOR_MAX_INJECTS_PER_HOUR) and disable the task that fires too frequently.',
  lifetime_inject: 'The lifetime inject counter is exhausted (REMO_AUTOMATION_LIFETIME_INJECT_CAP). Review what has been injecting, then reset the counter in Automation settings if it is safe.',
  programmatic_halt: 'Programmatic spend reached its halt threshold. Review programmatic credit usage and the tasks that run without a person at the terminal.',
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function buildEscalationEmail(event: CapHitEvent, reason: EscalationReason): { subject: string; text: string; html: string } {
  const cause = event.top_spender_task_id ?? event.task_id
  const causeLine = cause
    ? `cause: task ${safeText(cause, 64)}${event.share_pct != null ? ` (${safeText(event.share_pct, 8)}% of recent token use)` : ''}`
    : 'cause: unattributed'
  const lines = [
    `A ${event.cap} limit blocked automated work.`,
    `cap: ${event.cap}`,
    `limit reading: ${safeText(event.reason, 120)}`,
    causeLine,
    `what QC tried: ${REASON_WORDS[reason]}`,
    `what to do: ${REMEDIATION[event.cap]}`,
    'Further blocks for this cap will not send another email until the throttle window passes.',
  ]
  return {
    subject: `Automation limit reached: ${event.cap}`,
    text: lines.join('\n') + '\n',
    html: lines.map((l) => `<p>${esc(l)}</p>`).join(''),
  }
}

export async function escalate(
  event: CapHitEvent,
  reason: EscalationReason,
  ctx: EscalateCtx = {},
  deps: EscalateDeps = {},
): Promise<void> {
  let slotWon = false
  let claimedAt: Date | null = null
  const db = deps.db ?? (await defaultDb().catch(() => null))
  try {
    if (!db) throw new Error('db_unavailable')
    const nowMs = (deps.now ?? Date.now)()
    // 0. a decision that already has a (claimed) ledger row records its FINAL disposition,
    //    throttled or not: the audit row must not keep saying qc_enqueued after an escalation.
    if (ctx.ledgerId) {
      await setLedgerDisposition(db, event.user_id, ctx.ledgerId, DISPOSITION_FOR_REASON[reason]).catch((err: any) =>
        console.error(`[cap-qc] cap_qc.ledger_disposition_failed: ${err?.message ?? err}`),
      )
    }
    // 1. atomic throttle: the losers log and write nothing
    claimedAt = new Date(nowMs)
    slotWon = await tryEscalationSlot(db, event.user_id, event.cap, claimedAt, new Date(nowMs - escalationThrottleMs()))
    if (!slotWon) {
      console.log(`[cap-qc] cap_qc.escalation_throttled cap=${event.cap} reason=${reason}`)
      return
    }
    // 2. audit ledger (unless the decision already has a row)
    if (!ctx.ledgerId) {
      try {
        await insertLedger(db, {
          id: randomUUID(),
          user_id: event.user_id,
          cap: event.cap,
          origin: event.origin,
          task_id: event.task_id,
          session_id: event.session_id,
          top_spender_task_id: event.top_spender_task_id,
          share_pct: event.share_pct,
          window_bucket: windowBucket(nowMs, dedupeWindowMs()),
          disposition: DISPOSITION_FOR_REASON[reason],
        })
      } catch (err: any) {
        console.error(`[cap-qc] cap_qc.ledger_failed: ${err?.message ?? err}`)
      }
    }
    // 3. recipient + send
    const { email } = await userEmailAndTz(db, event.user_id)
    if (!email) {
      console.warn(`[cap-qc] cap_qc.no_recipient cap=${event.cap}`)
      slotWon = false
      await releaseEscalationSlot(db, event.user_id, event.cap, claimedAt)
      return
    }
    const send = deps.send ?? (async (m) => (await import('../lib/email.ts')).sendEmail(m))
    const ok = await send({ to: email, ...buildEscalationEmail(event, reason) })
    if (!ok) {
      slotWon = false
      await releaseEscalationSlot(db, event.user_id, event.cap, claimedAt)
    }
  } catch (err: any) {
    console.error(`[cap-qc] cap_qc.escalate_failed: ${err?.message ?? err}`)
    if (slotWon && db && claimedAt) await releaseEscalationSlot(db, event.user_id, event.cap, claimedAt).catch(() => {})
  }
}
