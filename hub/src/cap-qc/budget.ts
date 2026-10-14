// PTYCAP-09 budget + claim (AR-2, AR-3). Every probe FAILS CLOSED: an error reads as
// "exceeded" / "halted", never as permission to run.
import { randomUUID } from 'node:crypto'
import { capQcDailyRuns, dedupeWindowMs, windowBucket } from './flags.ts'
import { claimQcRunTx, defaultBeginDb, defaultDb, userEmailAndTz, type BeginDb, type ClaimResult } from './dal.ts'
import type { Cap } from './types.ts'

const DAY_MS = 86_400_000

export interface ClaimArgs {
  userId: string
  cap: Cap
  /** top spender task id, or '' (never null) */
  taskKey: string
  now: number
}

export async function claimQcRun(a: ClaimArgs, db?: BeginDb): Promise<ClaimResult> {
  const conn = db ?? (await defaultBeginDb())
  return claimQcRunTx(conn, {
    userId: a.userId,
    cap: a.cap,
    taskKey: a.taskKey,
    bucket: windowBucket(a.now, dedupeWindowMs()),
    ceiling: capQcDailyRuns(),
    since: new Date(a.now - DAY_MS),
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
