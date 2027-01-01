/**
 * Stale-work reaper (milestone WORK). Same shape + idempotency discipline as
 * `hub/src/ask/reaper.ts`: a work item whose CLI turn never completes would sit
 * `queued`/`dispatched` forever and the caller (a Desktop agent holding a client
 * email) would poll it forever.
 *
 * Ceiling is generous (default 45min) because a work turn does a real build + a
 * deploy-verify probe, unlike an ask. `finalizeWork` is a CONDITIONAL UPDATE, so a
 * reply landing the instant after a reap writes nothing — exactly one winner.
 */
import { deferWork, finalizeWork, loadOpenWorkRuns } from '../db/work-dal.ts'
import { getGraceBuffer } from '../dispatch/grace.ts'
import { isTokenLiveAnywhere } from '../dispatch/pipeline.ts'
import { verifyingNow } from './verifying.ts'

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (raw == null || raw === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function envFlagOn(raw: string | undefined): boolean {
  if (raw == null) return false
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase())
}

/** Hard work ceiling. Default 45min. */
export function workMaxMs(): number {
  return parsePositiveIntEnv(process.env.REMO_WORK_MAX_MS, 2_700_000)
}

/**
 * Longest an unsent item may wait in this process (queued behind the session's other runs, or parked
 * for a reconnect) before it is timed out. A released backlog takes its turn one at a time, so this
 * is far above the run ceiling.
 */
const WAITING_MAX_MS = 24 * 60 * 60 * 1000

/** Sweep cadence. Default 60s. */
export function workReaperIntervalMs(): number {
  return parsePositiveIntEnv(process.env.REMO_WORK_REAPER_INTERVAL_MS, 60_000)
}

export interface WorkReaperDeps {
  loadOpenWorkRuns: typeof loadOpenWorkRuns
  finalizeWork: typeof finalizeWork
  deferWork: typeof deferWork
  isHalted: (args: { userId: string; sessionId: string }) => Promise<boolean>
  /** True while the dispatch pipeline still holds this item and can send it. */
  isWaiting: (workId: string) => boolean
  /** Ends a timed-out item's turn and frees the session's dispatch slot. */
  endRun: (workId: string) => Promise<void>
}

const REAL_DEPS: WorkReaperDeps = {
  loadOpenWorkRuns,
  finalizeWork,
  deferWork,
  isWaiting: (workId) => isTokenLiveAnywhere(workId) || getGraceBuffer().has(workId),
  isHalted: async (args) =>
    (await (await import('../dispatch/automation-controls.ts')).isAutomationHalted(args)).halted,
  endRun: async (workId) =>
    (await import('../dispatch/stop-runs.ts')).endTimedOutRun(workId, 'work_timeout'),
}

/** One pass. Returns the work ids this pass actually finalized (won the race for). */
export async function reapStaleWork(
  now: number = Date.now(),
  deps?: Partial<WorkReaperDeps>,
): Promise<string[]> {
  const d: WorkReaperDeps = { ...REAL_DEPS, ...deps }
  const reaped: string[] = []

  let rows: Awaited<ReturnType<typeof loadOpenWorkRuns>> = []
  try {
    rows = await d.loadOpenWorkRuns()
  } catch (err: any) {
    console.warn(`[work-reaper] open-work load failed: ${err?.message ?? err}`)
    return reaped
  }

  const ceiling = workMaxMs()
  for (const row of rows) {
    if (!(now - row.created_at_ms >= ceiling)) continue
    if (verifyingNow.has(row.id)) continue
    try {
      // A waiting item is not hung. Nor is it re-armed: the pipeline still holds it, and a halt is
      // handled when its turn comes (`markSkipped` / `onParkExpire` defer it then).
      const waiting = row.status === 'queued' && d.isWaiting(row.id)
      if (waiting && now - row.created_at_ms < Math.max(ceiling, WAITING_MAX_MS)) continue
      // Claimed, never sent and no longer held by the pipeline, while halted: hold it.
      if (
        !waiting &&
        row.status === 'queued' &&
        (await d.isHalted({ userId: row.user_id, sessionId: row.session_id })) &&
        (await d.deferWork(row.id, row.user_id))
      ) continue
      // Checked again after the awaits above, and the write only applies to the status and claim
      // that were loaded: a reply that started publishing, or a re-arm, in between wins.
      if (verifyingNow.has(row.id)) continue
      const won = await d.finalizeWork(
        row.id, 'timeout', { reason: 'work_timeout' }, row.status, row.claimed_at ?? null)
      if (!won) continue
      reaped.push(row.id)
      await d.endRun(row.id)
    } catch (err: any) {
      console.warn(`[work-reaper] reap failed work=${row.id}: ${err?.message ?? err}`)
    }
  }
  return reaped
}

let sweepTimer: ReturnType<typeof setInterval> | null = null

/** Start the periodic sweep (idempotent). No-op when REMO_WORK_REAPER_DISABLED. */
export function startWorkReaperSweep(): void {
  if (envFlagOn(process.env.REMO_WORK_REAPER_DISABLED)) {
    console.log('[work-reaper] disabled via REMO_WORK_REAPER_DISABLED — sweep not started')
    return
  }
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    reapStaleWork().catch((err) =>
      console.warn(`[work-reaper] sweep pass failed: ${err?.message ?? err}`),
    )
  }, workReaperIntervalMs())
  ;(sweepTimer as any)?.unref?.()
}

export function stopWorkReaperSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }
}
