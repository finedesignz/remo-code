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

// Bounded admission: a cap-hit storm (thousands of distinct keys) must not fan out into thousands
// of concurrent attribution/DB handlers. Excess events are SHED (counted + logged); the DB claim
// dedupe stays authoritative, so shedding can only drop a notification opportunity, never double-run.
const MAX_INFLIGHT = 32
const MAX_INFLIGHT_PER_USER = 4
let inflight = 0
let shed = 0
const inflightByUser = new Map<string, number>()

function admit(userId: string): boolean {
  const mine = inflightByUser.get(userId) ?? 0
  if (inflight >= MAX_INFLIGHT || mine >= MAX_INFLIGHT_PER_USER) return false
  inflight++
  inflightByUser.set(userId, mine + 1)
  return true
}

function leave(userId: string): void {
  inflight--
  const mine = (inflightByUser.get(userId) ?? 1) - 1
  if (mine <= 0) inflightByUser.delete(userId)
  else inflightByUser.set(userId, mine)
}

/** Test seam: number of events shed by bounded admission since the last reset. */
export function _shedCount(): number {
  return shed
}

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
  inflight = 0
  shed = 0
  inflightByUser.clear()
}

export async function emitCapHit(req: DispatchRequest, reason: string): Promise<void> {
  const cap0 = capFromReason(reason)
  if (!cap0) return
  if (!admit(req.userId)) {
    shed++
    console.warn(`[cap-qc] cap_qc.emit_shed cap=${cap0} shed_total=${shed}`)
    return
  }
  try {
    const cap = cap0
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
  } finally {
    leave(req.userId)
  }
}
