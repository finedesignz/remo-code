// hub/src/api/automation.ts
// PTYCAP-04-05: owner-facing automation controls (API, env break-glass, and the web card in
// Settings > Usage, web/src/components/AutomationSwitchCard.tsx).
//
//   GET  /api/automation/kill-switch          - env flag + the caller's engaged rows (+ global)
//   POST /api/automation/kill-switch/engage   - {scope, session_id?, reason?, stop_running?}; NO step-up (emergency stop)
//   POST /api/automation/kill-switch/release  - same body; step-up applied at mount time (index.ts)
//   POST /api/automation/lifetime/reset       - {counter_key}; step-up applied at mount time (index.ts)
//
// Tenancy: user scope is always the caller's own id (a body user_id is never read);
// session scope verifies sessions.user_id equals the caller; global requires the
// admin role (checked here, not by prefix middleware, because user and session scope
// are open to every authenticated user). Engage writes a row only (D-07) and this
// module must not import the supervisor registry. The one opt-in exception is `stop_running`, which
// also interrupts running automated turns (dispatch/stop-running.ts); a session itself is never stopped.

import { Hono } from 'hono'
import { z } from 'zod'
import { sql } from '../db/postgres'
import {
  engageKillSwitch,
  releaseKillSwitch,
  getKillSwitchState,
  resetLifetimeCounter,
  type KillScope,
} from '../dispatch/automation-controls'

type Env = { Variables: { userId: string; userRole?: string } }

export const automationApi = new Hono<Env>()

const ScopeBody = z.object({
  scope: z.enum(['global', 'user', 'session']),
  session_id: z.string().min(1).max(200).optional(),
  reason: z.string().max(500).optional(),
  /** Engage only: also interrupt automated turns already running in the scope. Default false. */
  stop_running: z.boolean().optional(),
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

/**
 * Tell open browsers that the switch changed so they re-read GET /kill-switch. The event names the
 * scope only: who engaged it and why stay behind the GET's role check. A global change reaches every
 * user. Best-effort: a failed broadcast never changes the response. Late import keeps the router light.
 */
async function announceChange(scope: KillScope, userId: string): Promise<void> {
  try {
    const m = await import('../ws/registry')
    const event = { type: 'automation_switch_changed', scope }
    if (scope === 'global') m.broadcastToAllUsers(event)
    else m.broadcastToUser(userId, event)
  } catch (err: any) {
    console.warn(`[automation-api] change broadcast failed: ${err?.message ?? err}`)
  }
}

/** Display names for halted sessions. A deleted session has no entry (its halt can no longer matter). */
async function sessionNames(userId: string, ids: string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map()
  const rows = await sql<{ id: string; name: string | null }[]>`
    SELECT id::text AS id, name FROM sessions
    WHERE id::text = ANY(${ids}::text[]) AND user_id::text = ${userId} AND deleted_at IS NULL
  `
  return new Map(rows.map((r) => [r.id, r.name]))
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
  | { ok: true; scope: KillScope; sessionId: string | null; reason: string | null; stopRunning: boolean }
  | { ok: false; res: Response }

/** Shared body + tenancy validation for engage and release. */
async function resolveScope(c: any): Promise<Resolved> {
  const userId = c.get('userId') as string
  const parsed = ScopeBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return { ok: false, res: c.json({ error: 'invalid_input', detail: parsed.error.flatten() }, 400) }
  }
  const { scope, session_id, reason } = parsed.data
  const stopRunning = parsed.data.stop_running === true
  if (scope === 'global') {
    if ((c.get('userRole') as string | undefined) !== 'admin') {
      return { ok: false, res: c.json({ error: 'forbidden', reason: 'admin_required' }, 403) }
    }
    return { ok: true, scope, sessionId: null, reason: reason ?? null, stopRunning }
  }
  if (scope === 'session') {
    if (!session_id) {
      return { ok: false, res: c.json({ error: 'invalid_input', detail: 'session_id required for session scope' }, 400) }
    }
    if (!(await ownsSession(userId, session_id))) {
      return { ok: false, res: c.json({ error: 'not_found' }, 404) }
    }
    return { ok: true, scope, sessionId: session_id, reason: reason ?? null, stopRunning }
  }
  return { ok: true, scope, sessionId: null, reason: reason ?? null, stopRunning }
}

automationApi.get('/kill-switch', async (c) => {
  const userId = c.get('userId') as string
  const raw = await getKillSwitchState({ userId })
  const names = await sessionNames(userId, raw.sessions.flatMap((r) => (r.session_id ? [r.session_id] : [])))
  const state = {
    ...raw,
    sessions: raw.sessions.map((r) => ({
      ...r,
      session_name: names.get(r.session_id ?? '') ?? null,
      session_deleted: !names.has(r.session_id ?? ''),
    })),
  }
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
  if (!out.alreadyEngaged) void announceChange(r.scope, userId)
  const base = { engaged: true, alreadyEngaged: out.alreadyEngaged, scope: r.scope }
  if (!r.stopRunning) return c.json(base)
  // The switch is already on. A failure here must not read as "not engaged", so it is reported beside it.
  try {
    const { stopRunningAutomation } = await import('../dispatch/stop-running')
    return c.json({ ...base, running: await stopRunningAutomation({ scope: r.scope, userId, sessionId: r.sessionId }) })
  } catch (err: any) {
    console.error(`[automation-api] stop_running failed: ${err?.message ?? err}`)
    return c.json({ ...base, running: null })
  }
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
  if (out.released) {
    void announceChange(r.scope, userId)
    void resumeDeferredWork(r.scope, userId)
  }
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
