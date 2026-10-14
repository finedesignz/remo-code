// PTYCAP-09 escalation seam. Task 7 ships the contract (never throws); Task 8 adds the
// throttled ledger row + email.
import type { CapHitEvent, EscalationReason } from './types.ts'

export interface EscalateCtx {
  /** ledger row that already records this decision (no second row is written) */
  ledgerId?: string
}

export async function escalate(event: CapHitEvent, reason: EscalationReason, _ctx: EscalateCtx = {}): Promise<void> {
  console.warn(`[cap-qc] cap_qc.escalate cap=${event.cap} reason=${reason}`)
}
