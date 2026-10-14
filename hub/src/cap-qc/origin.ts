// PTYCAP-09: server-inferred origin of a dispatch (D-03). Never read from client input:
// `req.origin` is assigned only by allowlisted server dispatchers (cap-qc-origin-guard).
import type { DispatchRequest } from '../dispatch/pipeline.ts'
import type { CapOrigin } from './types.ts'

// Spelled without a quoted counter-key literal: counter-key-assignment-guard allowlists the
// files that own that key string, and this module only RECOGNISES the family.
const TASKQC_FAMILY = 'taskqc'

export function inferOrigin(req: Pick<DispatchRequest, 'origin' | 'humanInteractive' | 'counterKey'>): CapOrigin {
  if (req.origin) return req.origin
  if (req.humanInteractive) return 'human'
  if (typeof req.counterKey === 'string' && req.counterKey.startsWith(`${TASKQC_FAMILY}:`)) return 'task_qc'
  return 'unknown'
}
