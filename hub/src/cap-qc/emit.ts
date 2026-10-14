// PTYCAP-09 cap-hit emitter (D-02). Loaded ONLY via the dynamic import in dispatch()'s
// observeCapSkip, and only when REMO_CAP_QC_ENABLED is on. Fire-and-forget: it never throws
// and never affects the dispatch outcome that already returned.
import type { DispatchRequest } from '../dispatch/pipeline.ts'
import { attribute } from './attribute.ts'
import { handleCapHit } from './handle.ts'
import { inferOrigin } from './origin.ts'
import { capFromReason, type CapHitEvent } from './types.ts'

// In-process storm guard (D-10). NOT a correctness mechanism: the DB claim and throttle are
// the authority and survive restart. This only short-circuits repeat hits before any DB read.
const STORM_TTL_MS = 30_000
const STORM_MAX = 1000
const seen = new Map<string, number>()

function stormKey(req: DispatchRequest, cap: string, origin: string): string {
  return [req.userId, cap, origin, req.counterKey ?? req.sessionId].join('|')
}

/** true => already handled inside the TTL; skip. Records the hit otherwise. Bounded. */
function stormSuppressed(key: string, nowMs: number): boolean {
  const at = seen.get(key)
  if (at !== undefined && nowMs - at < STORM_TTL_MS) return true
  if (seen.size >= STORM_MAX) {
    for (const [k, t] of seen) if (nowMs - t >= STORM_TTL_MS) seen.delete(k)
    if (seen.size >= STORM_MAX) seen.delete(seen.keys().next().value as string)
  }
  seen.set(key, nowMs)
  return false
}

/** Test seam: clear the storm guard. */
export function _resetStormGuard(): void {
  seen.clear()
}

export async function emitCapHit(req: DispatchRequest, reason: string): Promise<void> {
  try {
    const cap = capFromReason(reason)
    if (!cap) return
    const origin = inferOrigin(req)
    const now = Date.now()
    if (stormSuppressed(stormKey(req, cap, origin), now)) return
    const a = await attribute({ userId: req.userId, sessionId: req.sessionId, budgetKey: req.counterKey })
    const event: CapHitEvent = {
      user_id: req.userId,
      cap,
      origin,
      reason,
      task_id: a.task_id,
      session_id: a.session_id,
      top_spender_task_id: a.top_spender_task_id,
      share_pct: a.share_pct,
      candidates: a.candidates,
      observed_at: new Date(now),
    }
    await handleCapHit(event)
  } catch (err: any) {
    console.error(`[cap-qc] cap_qc.emit_failed: ${err?.message ?? err}`)
  }
}
