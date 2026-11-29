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

/** Why a cap-hit was escalated instead of (or after) a QC run. Drives disposition + email wording. */
export type EscalationReason =
  | 'qc_origin'
  | 'not_eligible'
  | 'engine_off'
  | 'kill_switch'
  | 'spend_cap_exceeded'
  | 'no_budget'
  | 'unattributed'
  | 'unfixable'
  | 'no_qc_task'
  | 'qc_busy'
  | 'engine_error'

/** Ledger disposition recorded for each escalation reason. */
export const DISPOSITION_FOR_REASON: Readonly<Record<EscalationReason, Disposition>> = Object.freeze({
  qc_origin: 'escalated_qc_origin',
  not_eligible: 'escalated_not_eligible',
  engine_off: 'escalated_unfixable',
  kill_switch: 'escalated_kill_switch',
  spend_cap_exceeded: 'escalated_spend_cap_exceeded',
  no_budget: 'escalated_no_budget',
  unattributed: 'escalated_unfixable',
  unfixable: 'escalated_unfixable',
  no_qc_task: 'escalated_unfixable',
  qc_busy: 'escalated_unfixable',
  engine_error: 'escalated_unfixable',
})
