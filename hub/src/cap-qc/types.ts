// PTYCAP-09 cap-hit -> QC trigger: shared types. Type-only import from the pipeline.
import type { DispatchOrigin } from '../dispatch/pipeline.ts'

export type Cap = 'daily_token' | 'daily_cost' | 'session_inject_rate' | 'lifetime_inject' | 'programmatic_halt'

/** 'human' (PTY door) and 'unknown' (untagged caller) are notify-only. */
export type CapOrigin = DispatchOrigin | 'human' | 'unknown'

export type Disposition =
  | 'qc_enqueued'
  | 'deduped'
  | 'escalated_qc_origin'
  | 'escalated_no_budget'
  | 'escalated_kill_switch'
  | 'escalated_unfixable'
  | 'escalated_not_eligible'
  | 'escalated_spend_cap_exceeded'

export interface CapHitEvent {
  user_id: string
  cap: Cap
  origin: CapOrigin
  /** The gate's reason string (carries the number), e.g. over_daily_token_cap:5>=4. */
  reason: string
  task_id: string | null
  session_id: string | null
  top_spender_task_id: string | null
  share_pct: number | null
  /** Top-N attributable task ids; the ONLY scope a cap-triggered pass may use. */
  candidates: string[]
  observed_at: Date
}

// Reason prefix -> cap. One place (D-02). Anything else is not a cap.
const REASON_PREFIXES: ReadonlyArray<readonly [string, Cap]> = [
  ['over_daily_token_cap', 'daily_token'],
  ['over_daily_cost_cap', 'daily_cost'],
  ['over_session_inject_rate', 'session_inject_rate'],
  ['lifetime_inject_exhausted', 'lifetime_inject'],
  ['programmatic_credit_halt', 'programmatic_halt'],
]

export function capFromReason(reason: string): Cap | null {
  for (const [prefix, cap] of REASON_PREFIXES) {
    if (reason.startsWith(prefix)) return cap
  }
  return null
}
