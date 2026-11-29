// PTYCAP-09 cap-hit handler (D-09). Every branch before the claim ends in an escalation;
// the only call to runCapQc is after a `claimed` result. No module-level decision state.
import { escalate } from './escalate.ts'
import type { ClaimArgs } from './budget.ts'
import type { ClaimResult } from './dal.ts'
import type { RunArgs } from './run.ts'
import type { CapHitEvent } from './types.ts'

export interface HandleDeps {
  isTaskQcEnabled?: () => boolean
  killSwitchHalted?: (userId: string) => Promise<boolean>
  spendCapExceeded?: (userId: string) => Promise<boolean>
  claimQcRun?: (a: ClaimArgs) => Promise<ClaimResult>
  runCapQc?: (a: RunArgs) => Promise<void>
  /** ledger insert for the claimed decision (id = claim event id) */
  recordClaimed?: (event: CapHitEvent, eventId: string, bucket: string) => Promise<void>
  /** cheap pre-claim checks: an enabled QC task exists and has no open run */
  qcPrecheck?: (userId: string) => Promise<'ok' | 'no_qc_task' | 'qc_busy'>
}

export async function handleCapHit(event: CapHitEvent, deps: HandleDeps = {}): Promise<void> {
  if (event.origin === 'task_qc') { await escalate(event, 'qc_origin'); return }

  try {
    // 2. only server-tagged automation origins may trigger QC; human and untagged are notify-only
    if (event.origin === 'human' || event.origin === 'unknown') return await escalate(event, 'not_eligible')

    // 3. engine flag, 4. kill switch, 5. spend caps (all fail closed; programmatic_halt IS a spend state)
    const budget = await import('./budget.ts')
    const blocked = await budget.eligibilityBlock(event, deps)
    if (blocked) return await escalate(event, blocked)

    // 6. scope may only narrow: no attributable cause => escalate, never a user-wide audit
    if (event.candidates.length === 0) return await escalate(event, 'unattributed')

    // 6b. cheap eligibility BEFORE the claim: no QC task / QC busy must not burn a daily slot or dedupe key
    const pre = await (deps.qcPrecheck ?? defaultQcPrecheck)(event.user_id)
    if (pre !== 'ok') return await escalate(event, pre)

    // 7. claim + budget in one locked transaction (window bucket + 24h cutoff come from the DB clock)
    const taskKey = event.top_spender_task_id ?? event.task_id ?? event.candidates[0] ?? ''
    const claim = await (deps.claimQcRun ?? ((a: ClaimArgs) => budget.claimQcRun(a)))({
      userId: event.user_id,
      cap: event.cap,
      taskKey,
    })
    if (claim.kind === 'deduped') return
    if (claim.kind === 'no_budget') return await escalate(event, 'no_budget')

    // 8. claimed: audit row, then the bounded pass scoped to the candidates
    try {
      await (deps.recordClaimed ?? defaultRecordClaimed)(event, claim.eventId, claim.bucket)
    } catch (err: any) {
      console.error(`[cap-qc] cap_qc.ledger_failed: ${err?.message ?? err}`)
    }
    const run = deps.runCapQc ?? (await import('./run.ts')).runCapQc
    await run({ event, candidates: event.candidates, eventId: claim.eventId })
  } catch (err: any) {
    console.error(`[cap-qc] cap_qc.handle_failed: ${err?.message ?? err}`)
    await escalate(event, 'engine_error')
  }
}

async function defaultQcPrecheck(userId: string): Promise<'ok' | 'no_qc_task' | 'qc_busy'> {
  const dal = await import('./dal.ts')
  const db = await dal.defaultDb()
  const taskId = await dal.findQcTaskId(db, userId)
  if (!taskId) return 'no_qc_task'
  return (await dal.hasOpenQcRun(db, taskId)) ? 'qc_busy' : 'ok'
}

async function defaultRecordClaimed(event: CapHitEvent, eventId: string, bucket: string): Promise<void> {
  const dal = await import('./dal.ts')
  await dal.insertLedger(await dal.defaultDb(), {
    id: eventId,
    user_id: event.user_id,
    cap: event.cap,
    origin: event.origin,
    task_id: event.task_id,
    session_id: event.session_id,
    top_spender_task_id: event.top_spender_task_id,
    share_pct: event.share_pct,
    window_bucket: bucket,
    disposition: 'qc_enqueued',
  })
}
