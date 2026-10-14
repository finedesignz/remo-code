// PTYCAP-09 budget + claim (AR-2, AR-3). Every probe FAILS CLOSED: an error reads as
// "exceeded" / "halted", never as permission to run.
import { randomUUID } from 'node:crypto'
import { capQcDailyRuns, dedupeWindowMs } from './flags.ts'
import { claimQcRunTx, defaultBeginDb, defaultDb, userEmailAndTz, type BeginDb, type ClaimResult } from './dal.ts'
import type { Cap, CapHitEvent, EscalationReason } from './types.ts'

export interface ClaimArgs {
  userId: string
  cap: Cap
  /** top spender task id, or '' (never null) */
  taskKey: string
}

export async function claimQcRun(a: ClaimArgs, db?: BeginDb): Promise<ClaimResult> {
  const conn = db ?? (await defaultBeginDb())
  return claimQcRunTx(conn, {
    userId: a.userId,
    cap: a.cap,
    taskKey: a.taskKey,
    windowMs: dedupeWindowMs(),
    ceiling: capQcDailyRuns(),
    eventId: randomUUID(),
  })
}

export interface SpendDeps {
  timezone?: (userId: string) => Promise<string>
  tokenOver?: (userId: string, tz: string) => Promise<boolean>
  costOver?: (userId: string, tz: string) => Promise<boolean>
}

/** true when the token OR cost cap is currently over (D-08). Any error => true. */
export async function spendCapExceeded(userId: string, deps: SpendDeps = {}): Promise<boolean> {
  try {
    const tz = await (deps.timezone ?? (async (u: string) => (await userEmailAndTz(await defaultDb(), u)).timezone))(userId)
    const tokenOver =
      deps.tokenOver ?? (async (u: string, z: string) => (await (await import('../dispatch/gates.ts')).getTokenCapStatus(u, z)).over)
    const costOver =
      deps.costOver ?? (async (u: string, z: string) => (await (await import('../dispatch/gates.ts')).getCostCapStatus(u, z)).over)
    return (await tokenOver(userId, tz)) || (await costOver(userId, tz))
  } catch {
    return true
  }
}

export interface HaltDeps {
  halt?: (args: { userId: string }) => Promise<{ ok: boolean }>
}

/** true when the kill switch is engaged. Any error => true. */
export async function killSwitchHalted(userId: string, deps: HaltDeps = {}): Promise<boolean> {
  try {
    const halt =
      deps.halt ?? (async (a: { userId: string }) => (await import('../dispatch/automation-controls.ts')).haltBeforeMachineSend(a))
    return !(await halt({ userId })).ok
  } catch {
    return true
  }
}

export interface EligibilityDeps {
  isTaskQcEnabled?: () => boolean
  killSwitchHalted?: (userId: string) => Promise<boolean>
  spendCapExceeded?: (userId: string) => Promise<boolean>
}

/**
 * The ordered "may a cap-triggered QC run start/continue" checks: engine flag, kill switch,
 * spend caps (token + cost; a programmatic_halt cap-hit IS a spend-cap state). Returns the
 * escalation reason that blocks, or null when eligible. Used before the claim (handle.ts) and
 * again right before the engine pass (run.ts), so state that flipped in between is honoured.
 */
export async function eligibilityBlock(event: CapHitEvent, deps: EligibilityDeps = {}): Promise<EscalationReason | null> {
  const engineOn = deps.isTaskQcEnabled ?? (await import('../task-qc/flags.ts')).isTaskQcEnabled
  if (!engineOn()) return 'engine_off'
  if (await (deps.killSwitchHalted ?? killSwitchHalted)(event.user_id)) return 'kill_switch'
  if (event.cap === 'programmatic_halt') return 'spend_cap_exceeded'
  if (await (deps.spendCapExceeded ?? spendCapExceeded)(event.user_id)) return 'spend_cap_exceeded'
  return null
}
