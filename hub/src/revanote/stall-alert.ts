// hub/src/revanote/stall-alert.ts
//
// Owner-visible alert when revanote intake silently stalls.
//
// BACKGROUND (see scratchpad diagnosis 2026-09, memory
// project_revanote_intake_blocked_twice.md): all ~23 revanote client sites map
// onto ONE remo-code session (`hyperoptimized-sites`, in-flight cap 1). When
// that single session wedges, EVERY client's annotations silently pile up as
// `failed`/`failed_offline`/parked-`pending` with zero owner-visible signal —
// the callback to revanote reports the failure, but nothing tells the owner.
// This sweep is the missing alarm, not a fix to the one-session-per-fleet
// architecture (out of scope).
//
// Two independent stall signatures, modeled on `scheduler/run-reaper.ts`:
//
//   A. STALLED ANNOTATIONS — an annotation has been sitting unresolved past
//      REMO_REVANOTE_STALL_PARKED_MAX_MS (default 1h) in one of:
//        - parked offline:  status='pending' AND skip_reason='session_offline'
//        - rejected:        status='failed'  (session_busy / budget / no_target)
//        - target-offline:  status='failed_offline' (grace TTL lapsed)
//        - orphaned:        status='dispatched' with NO in_flight annotation_runs row
//                           (crash between the send-time claim and the run insert, or a
//                           throw in markFailed) -- invisible to both sweeps. Alert only:
//                           never auto-resent, the prompt may already have gone out.
//      Age is measured from `dispatched_at` when set, else `received_at`.
//      The terminal/alert-only kinds (failed, failed_offline, orphaned) only
//      count while younger than REMO_REVANOTE_STALL_TERMINAL_LOOKBACK_MS
//      (default 24h) -- nothing drains them, so without a floor months-old
//      history alerted forever as a "current" stall.
//
//   B. STUCK IN-FLIGHT RUNS — an `annotation_runs` row has sat `status='in_flight'`
//      past REMO_REVANOTE_STALL_RUN_MAX_MS (default 30min). The dispatcher's own
//      `finalizeTimeoutMs` (default 20min) is supposed to force a finalize before
//      this — a run still in_flight at 30min means even that forced fallback
//      never fired (session wedged / process stuck), which is a strictly worse
//      signal than A and worth its own threshold.
//
// De-dup: ONE row per user in `revanote_stall_alerts` tracks `last_alert_at`.
// A user with any qualifying stall gets AT MOST one fan-out per
// REMO_REVANOTE_STALL_COOLDOWN_MS (default 1h) — never one email per annotation
// (there can be dozens across 23 sites at once).
//
// Channel: reuses the existing orchestrator fan-out (`orchestrator/notify.ts`
// `fanOutNotify` — telegram + in-app + emails4agents email), per-user opt-in
// respected. No new transport invented.

import { sql } from '../db/postgres.ts'
import { fanOutNotify, type NotifyDeps } from '../orchestrator/notify.ts'
import { notifyIncidentChannels, clearRecoveredIncidents } from './alert-state.ts'
import { batchRunMaxMs } from './batch-dispatch.ts'

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (raw == null || raw === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function envFlagOn(raw: string | undefined): boolean {
  if (raw == null) return false
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase())
}

/** Age threshold for a parked/rejected/target-offline annotation. Default 1h. */
export const STALL_PARKED_MAX_MS = parsePositiveIntEnv(
  process.env.REMO_REVANOTE_STALL_PARKED_MAX_MS,
  3_600_000,
)

/**
 * Lookback window for TERMINAL / alert-only rows (status 'failed',
 * 'failed_offline', and orphaned 'dispatched'). Default 24h.
 *
 * Those rows are never drained by any sweep: 'failed'/'failed_offline' are
 * terminal (their rejection callback already went to revanote) and an orphaned
 * 'dispatched' row is alert-only by design (never auto-resent). Without an
 * upper age bound, every such row ever written counted as a CURRENT intake
 * stall forever, so the alert never cleared and its "oldest" figure grew
 * without limit (e.g. ~190241m, i.e. months-old history). Only rows that went
 * stale within this window count as an active stall; parked-offline 'pending'
 * rows stay unbounded because the batch sweep does re-dispatch them, so an old
 * one is a genuine live stall.
 */
export const STALL_TERMINAL_LOOKBACK_MS = parsePositiveIntEnv(
  process.env.REMO_REVANOTE_STALL_TERMINAL_LOOKBACK_MS,
  86_400_000,
)

/**
 * Age threshold for a stuck in_flight annotation_run. Default 30min.
 * Only applies to a SINGLE-annotation run. A batch-dispatched run (its
 * annotation carries `payload_raw.batch_id`) legitimately runs up to the
 * batch ceiling from `batch-dispatch.ts` `batchRunMaxMs()` (default 2h,
 * `REMO_REVANOTE_BATCH_RUN_MAX_MS`) — reading that live knob here instead of
 * duplicating its default avoids false-alarming on a healthy batch turn that
 * simply takes longer than a single comment's reply.
 */
export const STALL_RUN_MAX_MS = parsePositiveIntEnv(
  process.env.REMO_REVANOTE_STALL_RUN_MAX_MS,
  1_800_000,
)

/**
 * The in_flight age threshold to apply to one annotation_run, given whether
 * its annotation carries `payload_raw.batch_id`. Single source of truth for
 * both the SQL cutoff below and anything else that needs to reason about "is
 * this run stuck yet" — never duplicate the batch ceiling's default here.
 */
export function runStallThresholdMs(isBatch: boolean): number {
  return isBatch ? batchRunMaxMs() : STALL_RUN_MAX_MS
}

/** Sweep cadence. Default 5min. */
export const STALL_SWEEP_INTERVAL_MS = parsePositiveIntEnv(
  process.env.REMO_REVANOTE_STALL_SWEEP_INTERVAL_MS,
  300_000,
)

/** Per-user re-alert cooldown, so a persistent stall doesn't spam. Default 1h. */
export const STALL_COOLDOWN_MS = parsePositiveIntEnv(
  process.env.REMO_REVANOTE_STALL_COOLDOWN_MS,
  3_600_000,
)

export interface UserStallSummary {
  user_id: string
  parked_count: number
  parked_oldest_ms: number | null
  stuck_run_count: number
  stuck_run_oldest_ms: number | null
  parked_fingerprint?: string
  run_fingerprint?: string
}

/** Injectable seams (tests swap these; defaults are the real adapters). */
export interface StallAlertDeps {
  loadStalledPerUser: (now: number) => Promise<UserStallSummary[]>
  clearRecovered: (activeUsers: string[], observedAt: number) => Promise<void>
  notify: (input: {
    userId: string
    sessionId: string
    detail: string
    fingerprint: string
    now: number
  }) => Promise<{ delivered: string[] }>
}

const REAL_DEPS: StallAlertDeps = {
  loadStalledPerUser: async (now: number) => {
    const parkedCutoff = new Date(now - STALL_PARKED_MAX_MS)
    const terminalFloor = new Date(now - Math.max(STALL_TERMINAL_LOOKBACK_MS, STALL_PARKED_MAX_MS))
    const singleRunCutoff = new Date(now - runStallThresholdMs(false))
    const batchRunCutoff = new Date(now - runStallThresholdMs(true))

    const parkedRows = await sql<
      { user_id: string; cnt: string; oldest: string; fingerprint: string }[]
    >`
      SELECT user_id, COUNT(*) AS cnt, MIN(COALESCE(dispatched_at, received_at)) AS oldest,
             md5(string_agg(id::text || status || coalesce(current_run_id::text, ''), '|' ORDER BY id)) AS fingerprint
      FROM annotations
      WHERE (
        (status = 'pending' AND skip_reason = 'session_offline')
        OR (
          (
            status IN ('failed', 'failed_offline')
            OR (status = 'dispatched' AND NOT EXISTS (
              SELECT 1 FROM annotation_runs r
               WHERE r.annotation_id = annotations.id AND r.status = 'in_flight'
            ))
          )
          AND COALESCE(dispatched_at, received_at) >= ${terminalFloor}
        )
      )
      AND COALESCE(dispatched_at, received_at) < ${parkedCutoff}
      GROUP BY user_id
    `

    // A batch-dispatched run's annotation carries `payload_raw.batch_id` — it
    // legitimately runs up to `batchRunCutoff` (the batch ceiling), not the
    // single-annotation `singleRunCutoff`, so a healthy multi-hour batch turn
    // never trips this as a false stall.
    const stuckRunRows = await sql<
      { user_id: string; cnt: string; oldest: string; fingerprint: string }[]
    >`
      SELECT ar.user_id, COUNT(*) AS cnt, MIN(ar.started_at) AS oldest,
             md5(string_agg(ar.id::text, '|' ORDER BY ar.id)) AS fingerprint
      FROM annotation_runs ar
      LEFT JOIN annotations a ON a.id = ar.annotation_id
      WHERE ar.status = 'in_flight'
      AND (
        (NULLIF(a.payload_raw->>'batch_id','') IS NOT NULL AND ar.started_at < ${batchRunCutoff})
        OR (NULLIF(a.payload_raw->>'batch_id','') IS NULL AND ar.started_at < ${singleRunCutoff})
        OR (a.id IS NULL AND ar.started_at < ${singleRunCutoff})
      )
      GROUP BY ar.user_id
    `

    const byUser = new Map<string, UserStallSummary>()
    for (const r of parkedRows) {
      byUser.set(r.user_id, {
        user_id: r.user_id,
        parked_count: Number(r.cnt),
        parked_fingerprint: r.fingerprint,
        parked_oldest_ms: new Date(r.oldest).getTime(),
        stuck_run_count: 0,
        stuck_run_oldest_ms: null,
      })
    }
    for (const r of stuckRunRows) {
      const existing = byUser.get(r.user_id)
      if (existing) {
        existing.run_fingerprint = r.fingerprint
        existing.stuck_run_count = Number(r.cnt)
        existing.stuck_run_oldest_ms = new Date(r.oldest).getTime()
      } else {
        byUser.set(r.user_id, {
          user_id: r.user_id,
          parked_count: 0,
          parked_oldest_ms: null,
          stuck_run_count: Number(r.cnt),
          run_fingerprint: r.fingerprint,
          stuck_run_oldest_ms: new Date(r.oldest).getTime(),
        })
      }
    }
    return [...byUser.values()]
  },

  clearRecovered: (activeUsers, observedAt) => clearRecoveredIncidents('stall', activeUsers, observedAt),
  notify: ({ userId, sessionId, detail, fingerprint, now }) =>
    notifyIncidentChannels({ userId, sessionId, event: 'failure', level: 'blocking', detail,
      channels: ['telegram', 'inapp', 'email'] }, 'stall', fingerprint, now, STALL_COOLDOWN_MS),
}

function formatDetail(s: UserStallSummary, now: number): string {
  const parts: string[] = []
  if (s.parked_count > 0) {
    const ageMin = s.parked_oldest_ms != null ? Math.round((now - s.parked_oldest_ms) / 60_000) : 0
    parts.push(`${s.parked_count} revanote annotation(s) parked/rejected/target-offline/orphaned-dispatched (oldest ~${ageMin}m)`)
  }
  if (s.stuck_run_count > 0) {
    const ageMin = s.stuck_run_oldest_ms != null ? Math.round((now - s.stuck_run_oldest_ms) / 60_000) : 0
    parts.push(`${s.stuck_run_count} revanote run(s) stuck in-flight (oldest ~${ageMin}m)`)
  }
  return `Revanote intake looks stalled: ${parts.join('; ')}. Check the client-site session.`
}

/**
 * One sweep pass: find every user with a qualifying stall signature and fan
 * out at most one alert per user per STALL_COOLDOWN_MS. Best-effort per user —
 * one failure never aborts the pass. Returns the userIds actually alerted.
 */
export async function sweepRevanoteStalls(
  now: number = Date.now(),
  deps?: Partial<StallAlertDeps>,
): Promise<string[]> {
  const d: StallAlertDeps = { ...REAL_DEPS, ...deps }
  const alerted: string[] = []

  let summaries: UserStallSummary[] = []
  try {
    summaries = await d.loadStalledPerUser(now)
  } catch (err: any) {
    console.warn(`[revanote-stall-alert] load failed: ${err?.message ?? err}`)
    return alerted
  }

  try {
    await d.clearRecovered(summaries.filter(s => s.parked_count > 0 || s.stuck_run_count > 0).map(s => s.user_id), now)
  } catch (err) {
    console.warn('[revanote-stall-alert] recovery state failed', err)
    return alerted
  }

  for (const s of summaries) {
    if (s.parked_count === 0 && s.stuck_run_count === 0) continue
    try {
      const detail = formatDetail(s, now)
      const fingerprint = JSON.stringify([s.parked_fingerprint ?? [s.parked_count, s.parked_oldest_ms], s.run_fingerprint ?? [s.stuck_run_count, s.stuck_run_oldest_ms]])
      const result = await d.notify({ userId: s.user_id, sessionId: '', detail, fingerprint, now })
      if (result.delivered.length === 0) continue
      alerted.push(s.user_id)
      console.warn(`[revanote-stall-alert] alerted user=${s.user_id}: ${detail}`)
    } catch (err: any) {
      console.warn(`[revanote-stall-alert] alert failed for user=${s.user_id}: ${err?.message ?? err}`)
    }
  }

  return alerted
}

let sweepTimer: ReturnType<typeof setInterval> | null = null

/**
 * Start the periodic revanote-stall sweep (idempotent). No-op when
 * REMO_REVANOTE_STALL_DISABLED is set (1|true|yes|on).
 */
export function startRevanoteStallSweep(): void {
  if (envFlagOn(process.env.REMO_REVANOTE_STALL_DISABLED)) {
    console.log('[revanote-stall-alert] disabled via REMO_REVANOTE_STALL_DISABLED — sweep not started')
    return
  }
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    sweepRevanoteStalls().catch((err) =>
      console.warn(`[revanote-stall-alert] sweep pass failed: ${err?.message ?? err}`),
    )
  }, STALL_SWEEP_INTERVAL_MS)
  ;(sweepTimer as any)?.unref?.()
}

/** Stop the periodic sweep (test hook / graceful shutdown). */
export function stopRevanoteStallSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }
}

// Re-exported so callers/tests can type deps without importing notify.ts directly.
export type { NotifyDeps }
