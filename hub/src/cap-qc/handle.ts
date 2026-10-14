// PTYCAP-09 cap-hit handler (D-09). Every branch before the claim ends in an escalation;
// the only call to runCapQc is after a `claimed` result. No module-level decision state.
import { escalate } from './escalate.ts'
import { dedupeWindowMs, windowBucket } from './flags.ts'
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
  now?: () => number
}

export async function handleCapHit(event: CapHitEvent, deps: HandleDeps = {}): Promise<void> {
  if (event.origin === 'task_qc') { await escalate(event, 'qc_origin'); return }

  try {
    // 2. only server-tagged automation origins may trigger QC; human and untagged are notify-only
    if (event.origin === 'human' || event.origin === 'unknown') return await escalate(event, 'not_eligible')

    // 3. the trigger cannot outrun its engine
    const engineOn = deps.isTaskQcEnabled ?? (await import('../task-qc/flags.ts')).isTaskQcEnabled
    if (!engineOn()) return await escalate(event, 'engine_off')

    const budget = await import('./budget.ts')
    // 4. kill switch, 5. spend caps (both fail closed)
    if (await (deps.killSwitchHalted ?? budget.killSwitchHalted)(event.user_id)) return await escalate(event, 'kill_switch')
    if (await (deps.spendCapExceeded ?? budget.spendCapExceeded)(event.user_id)) return await escalate(event, 'spend_cap_exceeded')

    // 6. scope may only narrow: no attributable cause => escalate, never a user-wide audit
    if (event.candidates.length === 0) return await escalate(event, 'unattributed')

    // 7. claim + budget in one locked transaction
    const now = (deps.now ?? Date.now)()
    const taskKey = event.top_spender_task_id ?? event.task_id ?? event.candidates[0] ?? ''
    const claim = await (deps.claimQcRun ?? ((a: ClaimArgs) => budget.claimQcRun(a)))({
      userId: event.user_id,
      cap: event.cap,
      taskKey,
      now,
    })
    if (claim.kind === 'deduped') return
    if (claim.kind === 'no_budget') return await escalate(event, 'no_budget')

    // 8. claimed: audit row, then the bounded pass scoped to the candidates
    const bucket = windowBucket(now, dedupeWindowMs())
    try {
      await (deps.recordClaimed ?? defaultRecordClaimed)(event, claim.eventId, bucket)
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
