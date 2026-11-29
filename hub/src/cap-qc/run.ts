// PTYCAP-09 cap-triggered QC runner (D-06). Re-targets the Phase 8 machinery; adds no engine,
// no fix kind, and never dispatches, injects, launches a session or retries the capped work.
// Only reachable after handle.ts obtained a `claimed` result (eventId proves the claim).
import type { BeginDb } from './dal.ts'
import { eligibilityBlock, type EligibilityDeps } from './budget.ts'
import { capFromReason, type CapHitEvent } from './types.ts'
import { escalate, type EscalateDeps } from './escalate.ts'
import type { TaskQcResult } from '../task-qc/types.ts'

export interface RunArgs {
  event: CapHitEvent
  /** the ONLY audit scope: never widened */
  candidates: string[]
  /** claim event id (ledger row id) */
  eventId: string
}

type Claimed = { id: string } | null

export interface RunDeps extends EligibilityDeps {
  db?: BeginDb
  claimTaskQcRun?: (a: { taskId: string; userId: string; scheduledFor: Date }) => Promise<Claimed>
  reserveTaskQcSlot?: (userId: string, token: string) => Promise<{ ok: true } | { ok: false; reason: string }>
  releaseTaskQcSlot?: (userId: string, token: string) => Promise<void>
  runTaskQcPass?: (a: any) => Promise<TaskQcResult>
  deliverDigest?: (report: any, user: { email: string }, opts: { sendTimeoutMs?: number }) => Promise<{ delivered: boolean; shown: unknown[] }>
  finalizeRun?: (id: string, status: 'success' | 'failed' | 'skipped', error: string | null, fields?: Record<string, unknown>) => Promise<void>
  haltBeforeMachineSend?: (a: { userId: string }) => Promise<{ ok: boolean }>
  passTimeoutMs?: () => number
  /** re-enters the handler with an origin:'task_qc' event (AR-1 recursion closure) */
  /** test seam: escalation db/send/clock */
  escalateDeps?: EscalateDeps
  handleQcOrigin?: (event: CapHitEvent) => Promise<void>
}

export async function runCapQc(args: RunArgs, deps: RunDeps = {}): Promise<void> {
  const { event, candidates, eventId } = args
  const dal = await import('./dal.ts')
  const db = deps.db ?? (await dal.defaultBeginDb())
  const userId = event.user_id

  const taskId = await dal.findQcTaskId(db, userId)
  if (!taskId) return await escalate(event, 'no_qc_task', { ledgerId: eventId }, deps.escalateDeps)

  const finalize = deps.finalizeRun ?? (await import('../scheduler/dispatcher.ts')).finalizeRun
  const controls = await import('../dispatch/automation-controls.ts')
  const reserve = deps.reserveTaskQcSlot ?? controls.reserveTaskQcSlot
  const release = deps.releaseTaskQcSlot ?? controls.releaseTaskQcSlot
  const halt = deps.haltBeforeMachineSend ?? controls.haltBeforeMachineSend

  const claimTaskQcRun = deps.claimTaskQcRun ?? (await import('../task-qc/run-claim.ts')).claimTaskQcRun
  const run = await claimTaskQcRun({ taskId, userId, scheduledFor: new Date() })
  if (!run) return await escalate(event, 'qc_busy', { ledgerId: eventId }, deps.escalateDeps)
  await dal.setLedgerRun(db, userId, eventId, run.id).catch((err: any) =>
    console.error(`[cap-qc] cap_qc.ledger_run_failed: ${err?.message ?? err}`),
  )

  // Everything from the slot reserve through digest delivery + finalize is ONE guarded region:
  // ANY throw releases the lifetime slot (if held), finalizes the run row failed (only_if_active,
  // so a terminal row is never rewritten) and escalates. A pending row would block every later claim.
  let slotHeld = false
  let reserveAttempted = false
  let engineDone = false
  let appliedCount = 0
  let delivered = false
  // ONE deadline bounds the whole run (reserve, eligibility, engine, recipient lookup, cleanup), so a
  // stalled DB call can never leave the claimed run pending and block every later QC claim.
  const passTimeoutMs = (deps.passTimeoutMs ?? (() => 60_000))()
  const deadline = Date.now() + passTimeoutMs
  const within = <T,>(p: Promise<T>, ms: number): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const t = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error('cap_qc_deadline')), Math.max(1, ms))
    })
    return Promise.race([p, t]).finally(() => clearTimeout(timer))
  }
  const bound = <T,>(p: Promise<T>): Promise<T> => within(p, deadline - Date.now())
  const cleanup = <T,>(p: Promise<T>): Promise<T> => within(p, 5_000)
  try {
    reserveAttempted = true
    const reserved = await bound(reserve(userId, run.id))
    if (!reserved.ok) {
      await cleanup(finalize(run.id, 'skipped', reserved.reason, { only_if_active: true }))
      // the runner's own refusal is a task_qc-origin cap-hit: it spawns nothing and escalates once
      const handleQcOrigin = deps.handleQcOrigin ?? (async (e: CapHitEvent) => (await import('./handle.ts')).handleCapHit(e))
      return await handleQcOrigin({ ...event, origin: 'task_qc', reason: reserved.reason, cap: capFromReason(reserved.reason) ?? event.cap })
    }
    slotHeld = true

    // state may have flipped between the claim and now: revalidate immediately before the engine pass
    const blocked = await bound(eligibilityBlock(event, deps))
    if (blocked) {
      await cleanup(release(userId, run.id))
      slotHeld = false
      await cleanup(finalize(run.id, 'skipped', `cap_qc_${blocked}`, { only_if_active: true }))
      return await escalate(event, blocked, { ledgerId: eventId }, deps.escalateDeps)
    }

    const pass = deps.runTaskQcPass ?? (await import('../task-qc/engine.ts')).runTaskQcPass
    const result: TaskQcResult = await pass({
      userId,
      scope: { taskIds: candidates },
      origin: 'run_now',
      deps: { deadline, haltCheck: async () => ({ halted: !(await halt({ userId })).ok }) },
    })

    engineDone = true // fixes may be applied: the lifetime slot is spent from here on, never released
    appliedCount = result.applied.length
    const report = {
      findings: [...result.applied.map((a) => a.finding), ...result.proposals],
      applied: result.applied,
      truncated: result.truncated,
    }
    if (report.findings.length > 0) {
      const { email } = await bound(dal.userEmailAndTz(db, userId))
      const left = Math.floor(deadline - Date.now())
      if (email && left > 0) {
        const deliver = deps.deliverDigest ?? (await import('../task-qc/digest.ts')).deliverDigest
        const sent = await deliver(report, { email }, { sendTimeoutMs: left })
        delivered = sent.delivered
        if (delivered) {
          const shown = new Set<unknown>(sent.shown)
          const ids = (result.recorded ?? []).filter((r) => shown.has(r.finding)).map((r) => r.id)
          await markDelivered(db, userId, ids, deadline)
        }
      } else {
        console.warn(`[cap-qc] cap_qc.digest_skipped: ${email ? 'deadline' : 'no_recipient'}`)
      }
    }

    const snippet = JSON.stringify({
      applied: result.applied.length,
      proposals: result.proposals.length,
      digest_delivered: delivered,
    })
    await cleanup(finalize(run.id, 'success', null, { output_snippet: snippet, only_if_active: true }))
  } catch (err: any) {
    console.error(`[cap-qc] cap_qc.engine_failed: ${err?.message ?? err}`)
    // a reserve that timed out may still land later, so release whenever it was attempted; release is
    // keyed by token and idempotent. A completed engine pass keeps its slot (fixes were applied).
    const reserveUnknown = reserveAttempted && !slotHeld && err?.message === 'cap_qc_deadline'
    if ((slotHeld || reserveUnknown) && !engineDone)
      await cleanup(release(userId, run.id)).catch((e: any) => console.error(`[cap-qc] cap_qc.release_failed: ${e?.message ?? e}`))
    await cleanup(finalize(run.id, 'failed', 'cap_qc_engine_error', { only_if_active: true })).catch((e: any) =>
      console.error(`[cap-qc] cap_qc.finalize_failed: ${e?.message ?? e}`),
    )
    return await escalate(event, 'engine_error', { ledgerId: eventId }, deps.escalateDeps)
  }

  // nothing was fixed: the owner still hears about the cap, once (throttled)
  if (appliedCount === 0) await escalate(event, 'unfixable', { ledgerId: eventId }, deps.escalateDeps)
}

/** Only a DELIVERED digest marks its rows mailed. Deadline-bounded, scoped to the user, never throws. */
async function markDelivered(db: BeginDb, userId: string, ids: string[], deadline: number): Promise<void> {
  if (ids.length === 0) return
  try {
    const { boundedBegin, makeDeadlineArmer } = await import('../task-qc/findings.ts')
    const arm = makeDeadlineArmer(deadline)
    await boundedBegin(
      (cb) => db.begin(cb as any) as Promise<void>,
      arm,
      async (tx: any) => {
        await arm(tx)
        await tx`UPDATE task_qc_findings SET digest_sent_at = now() WHERE user_id = ${userId} AND id = ANY(${ids}::text[])`
      },
    )
  } catch (err: any) {
    console.error(`[cap-qc] cap_qc.mark_delivered_failed: ${err?.message ?? err}`)
  }
}
