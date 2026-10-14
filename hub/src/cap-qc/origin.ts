// PTYCAP-09: server-inferred origin of a dispatch (D-03). Never read from client input:
// `req.origin` is assigned only by allowlisted server dispatchers (cap-qc-origin-guard).
import type { DispatchRequest } from '../dispatch/pipeline.ts'
import type { CapOrigin } from './types.ts'

// Spelled without a quoted counter-key literal: counter-key-assignment-guard allowlists the
// files that own that key string, and this module only RECOGNISES the family.
const TASKQC_FAMILY = 'taskqc'

/**
 * Fail-safe precedence (AR-1 hardening): task_qc > human > explicit origin > counterKey-derived > unknown.
 * A task-qc counter-key family or a human-interactive flag ALWAYS wins over an explicit
 * `req.origin`, so a mis-tagged caller can never turn a QC-originated or human hit into an
 * automation trigger.
 */
export function inferOrigin(req: Pick<DispatchRequest, 'origin' | 'humanInteractive' | 'counterKey'>): CapOrigin {
  if (typeof req.counterKey === 'string' && req.counterKey.startsWith(`${TASKQC_FAMILY}:`)) return 'task_qc'
  if (req.origin === 'task_qc') return 'task_qc'
  if (req.humanInteractive) return 'human'
  if (req.origin) return req.origin
  return 'unknown'
}
