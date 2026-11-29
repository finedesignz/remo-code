// PTYCAP-09 cap-hit -> QC trigger: env knobs. LEAF module (imports nothing) so the
// dispatch pipeline can read the flag synchronously without loading the handler.
// All reads are call-time. See docs/cap-hit-qc.md.

export const ENABLED_ENV = 'REMO_CAP_QC_ENABLED'
export const DAILY_RUNS_ENV = 'REMO_CAP_QC_DAILY_RUNS'
export const DEDUPE_WINDOW_ENV = 'REMO_CAP_QC_DEDUPE_WINDOW_MS'
export const ESCALATION_THROTTLE_ENV = 'REMO_CAP_QC_ESCALATION_THROTTLE_MS'

export const ATTRIBUTION_WINDOW_MS = 86_400_000
export const TOP_N = 3

const DEFAULT_DAILY_RUNS = 3
const DEFAULT_DEDUPE_WINDOW_MS = 86_400_000
const DEFAULT_ESCALATION_THROTTLE_MS = 3_600_000

/** Default OFF. Truthy: 1|true|yes|on. */
export function isCapQcEnabled(): boolean {
  const v = (process.env[ENABLED_ENV] ?? '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

/**
 * Rolling-24h QC-run ceiling per user. Unset/blank => 3. FAILS CLOSED: a set value that
 * is not a positive finite integer yields 0 (always refuse), never "unbounded".
 */
export function capQcDailyRuns(): number {
  const raw = process.env[DAILY_RUNS_ENV]
  if (raw === undefined || raw.trim() === '') return DEFAULT_DAILY_RUNS
  const s = raw.trim()
  if (!/^\d+$/.test(s)) return 0
  const n = Number(s)
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

function positiveMs(name: string, dflt: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return dflt
  const n = Number(raw.trim())
  const ms = Math.floor(n)
  return Number.isFinite(n) && ms > 0 ? ms : dflt
}

/** Invalid/non-positive => default (never "no dedupe"). */
export function dedupeWindowMs(): number {
  return positiveMs(DEDUPE_WINDOW_ENV, DEFAULT_DEDUPE_WINDOW_MS)
}

/** Invalid/non-positive => default (never "no throttle"). */
export function escalationThrottleMs(): number {
  return positiveMs(ESCALATION_THROTTLE_ENV, DEFAULT_ESCALATION_THROTTLE_MS)
}

export function windowBucket(now: number, windowMs: number): string {
  return String(Math.floor(now / windowMs))
}
