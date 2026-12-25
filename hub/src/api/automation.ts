// hub/src/api/automation.ts
// PTYCAP-04-05: owner-facing automation controls (no UI; API plus env break-glass, D-17).
//
//   GET  /api/automation/kill-switch          - env flag + the caller's engaged rows (+ global)
//   POST /api/automation/kill-switch/engage   - {scope, session_id?, reason?}; NO step-up (emergency stop)
//   POST /api/automation/kill-switch/release  - same body; step-up applied at mount time (index.ts)
//   POST /api/automation/lifetime/reset       - {counter_key}; step-up applied at mount time (index.ts)
//   GET  /api/automation/caps                 - the caller's own caps, the hub's, and today's tokens
//   PUT  /api/automation/caps                 - {daily_tokens, lifetime_injects}; null = no cap of your own
//
// Tenancy: user scope is always the caller's own id (a body user_id is never read);
// session scope verifies sessions.user_id equals the caller; global requires the
// admin role (checked here, not by prefix middleware, because user and session scope
// are open to every authenticated user). Engage writes a row only (D-07): it never
// stops a running session and this module must not import the supervisor registry.

import { Hono } from 'hono'
import { z } from 'zod'
import { sql } from '../db/postgres'
import {
  engageKillSwitch,
  releaseKillSwitch,
  getKillSwitchState,
  resetLifetimeCounter,
  lifetimeInjectCap,
  type KillScope,
} from '../dispatch/automation-controls'
import { getAccountCaps, setAccountCaps } from '../db/account-caps-dal'
import { getTokenCapStatus } from '../dispatch/gates'

type Env = { Variables: { userId: string; userRole?: string } }

export const automationApi = new Hono<Env>()

const ScopeBody = z.object({
  scope: z.enum(['global', 'user', 'session']),
  session_id: z.string().min(1).max(200).optional(),
  reason: z.string().max(500).optional(),
})

const ResetBody = z.object({
  counter_key: z.string().min(1).max(300),
})

function audit(actor: string, action: string, target: string): void {
  console.log(`[automation-api] audit actor=${actor} action=${action} target=${target}`)
}

/**
 * PTYCAP-04-07 (panel F-4): a release brings deferred work back WITHOUT waiting for a reconnect.
 * Best-effort and event-driven: it runs only on a release that actually released a row, never
 * on engage, never polled. The supervisor-scoped sweep is used (the user-scoped one is rate
 * limited to once a minute). Each swept orphan is re-evaluated against its own user and session
 * halt scope, so work still halted by another scope stays deferred. Every error is swallowed and
 * logged; the caller does not await it, so it can never change the 200 or the released state.
 * Late dynamic import keeps the router light and keeps this file free of the registry (D-07).
 */
async function resumeDeferredWork(scope: KillScope, userId: string): Promise<void> {
  try {
    const m = await import('../orchestrator/orphan-resume')
    const sups = await m.listOnlineSupervisorsForRelease({ scope, userId })
    for (const s of sups) {
      try {
        await m.resumeOrphansForSupervisor({ userId: s.userId, supervisorId: s.supervisorId })
      } catch (err: any) {
        console.warn(`[automation-api] release resume failed supervisor=${s.supervisorId}: ${err?.message ?? err}`)
      }
    }
  } catch (err: any) {
    console.warn(`[automation-api] release resume sweep failed: ${err?.message ?? err}`)
  }
  // CORCH-01 (LD-12): deferred central-orchestrator work in this scope resumes on the same event.
  try {
    const c = await import('../corch/dispatcher.ts')
    await c.onKillSwitchReleased(scope, userId)
  } catch (err: any) {
    console.warn(`[automation-api] corch release resume failed: ${err?.message ?? err}`)
  }
}

async function ownsSession(userId: string, sessionId: string): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM sessions
    WHERE id::text = ${sessionId} AND user_id::text = ${userId} AND deleted_at IS NULL
    LIMIT 1
  `
  return rows.length > 0
}

type Resolved =
  | { ok: true; scope: KillScope; sessionId: string | null; reason: string | null }
  | { ok: false; res: Response }

/** Shared body + tenancy validation for engage and release. */
async function resolveScope(c: any): Promise<Resolved> {
  const userId = c.get('userId') as string
  const parsed = ScopeBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return { ok: false, res: c.json({ error: 'invalid_input', detail: parsed.error.flatten() }, 400) }
  }
  const { scope, session_id, reason } = parsed.data
  if (scope === 'global') {
    if ((c.get('userRole') as string | undefined) !== 'admin') {
      return { ok: false, res: c.json({ error: 'forbidden', reason: 'admin_required' }, 403) }
    }
    return { ok: true, scope, sessionId: null, reason: reason ?? null }
  }
  if (scope === 'session') {
    if (!session_id) {
      return { ok: false, res: c.json({ error: 'invalid_input', detail: 'session_id required for session scope' }, 400) }
    }
    if (!(await ownsSession(userId, session_id))) {
      return { ok: false, res: c.json({ error: 'not_found' }, 404) }
    }
    return { ok: true, scope, sessionId: session_id, reason: reason ?? null }
  }
  return { ok: true, scope, sessionId: null, reason: reason ?? null }
}

automationApi.get('/kill-switch', async (c) => {
  const userId = c.get('userId') as string
  const state = await getKillSwitchState({ userId })
  // QC m1: the global row is an operator record (who engaged it and why). A non-admin
  // learns only THAT automation is globally halted, never engaged_by / reason / ids.
  if ((c.get('userRole') as string | undefined) !== 'admin' && state.global) {
    return c.json({ ...state, global: { engaged: true as const } })
  }
  return c.json(state)
})

automationApi.post('/kill-switch/engage', async (c) => {
  const userId = c.get('userId') as string
  const r = await resolveScope(c)
  if (!r.ok) return r.res
  const out = await engageKillSwitch({
    scope: r.scope,
    userId: r.scope === 'global' ? null : userId,
    sessionId: r.sessionId,
    reason: r.reason,
    engagedBy: userId,
  })
  audit(userId, 'kill_switch_engage', r.scope === 'session' ? `session:${r.sessionId}` : r.scope)
  return c.json({ engaged: true, alreadyEngaged: out.alreadyEngaged, scope: r.scope })
})

automationApi.post('/kill-switch/release', async (c) => {
  const userId = c.get('userId') as string
  const r = await resolveScope(c)
  if (!r.ok) return r.res
  const out = await releaseKillSwitch({
    scope: r.scope,
    userId: r.scope === 'global' ? null : userId,
    sessionId: r.sessionId,
    releasedBy: userId,
  })
  audit(userId, 'kill_switch_release', r.scope === 'session' ? `session:${r.sessionId}` : r.scope)
  if (out.released) void resumeDeferredWork(r.scope, userId)
  return c.json({ released: out.released, scope: r.scope })
})

automationApi.post('/lifetime/reset', async (c) => {
  const userId = c.get('userId') as string
  const parsed = ResetBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input', detail: parsed.error.flatten() }, 400)
  const out = await resetLifetimeCounter({ userId, counterKey: parsed.data.counter_key, actor: userId })
  if (!out.ok) return c.json({ error: 'unknown_counter_key' }, 404)
  audit(userId, 'lifetime_reset', parsed.data.counter_key)
  return c.json({ ok: true, counter_key: parsed.data.counter_key })
})

// ── GOV-05: the account's own caps ───────────────────────────────────────────
const cap = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable()
const CapsBody = z.object({ daily_tokens: cap, lifetime_injects: z.number().int().positive().max(2_000_000_000).nullable() }).strict()

async function capsView(userId: string) {
  const own = await getAccountCaps(userId)
  const hubTokens = await getTokenCapStatus(userId, own.timezone)
  const { getTodayTokenTotal } = await import('../db/token-usage-dal')
  return {
    daily_tokens: own.daily_tokens,
    lifetime_injects: own.lifetime_injects,
    today_tokens: await getTodayTokenTotal(userId, own.timezone),
    // null = the operator switched the hub's daily token ceiling off
    hub: { daily_tokens: hubTokens.cap > 0 ? hubTokens.cap : null, lifetime_injects: lifetimeInjectCap() },
  }
}

/** True when this PUT raises or removes a cap. Loosening a limit needs a fresh login; tightening does not. */
export async function widensCaps(c: any): Promise<boolean> {
  const parsed = CapsBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return false // the handler rejects it
  const own = await getAccountCaps(c.get('userId') as string)
  return (['daily_tokens', 'lifetime_injects'] as const).some((k) => {
    const [was, next] = [own[k], parsed.data[k]]
    return was != null && (next == null || next > was)
  })
}

automationApi.get('/caps', async (c) => c.json(await capsView(c.get('userId') as string)))

automationApi.put('/caps', async (c) => {
  const userId = c.get('userId') as string
  const parsed = CapsBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input', detail: parsed.error.flatten() }, 400)
  const { hub } = await capsView(userId)
  const { daily_tokens, lifetime_injects } = parsed.data
  // An account may lower the hub's limits, never raise them.
  if (daily_tokens != null && hub.daily_tokens != null && daily_tokens > hub.daily_tokens) {
    return c.json({ error: 'above_hub_cap', field: 'daily_tokens', max: hub.daily_tokens }, 400)
  }
  if (lifetime_injects != null && lifetime_injects > hub.lifetime_injects) {
    return c.json({ error: 'above_hub_cap', field: 'lifetime_injects', max: hub.lifetime_injects }, 400)
  }
  await setAccountCaps(userId, parsed.data)
  audit(userId, 'account_caps', `daily_tokens=${daily_tokens} lifetime_injects=${lifetime_injects}`)
  return c.json(await capsView(userId))
})
