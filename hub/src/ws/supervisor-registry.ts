import type { ServerWebSocket } from 'bun'
import type { HubToSupervisor } from './supervisor-protocol'
import { broadcastToUser } from './registry'
import { setSupervisorState, touchSupervisor, listSupervisorsForUser } from '../db/supervisor-dal'
import { wsConnections } from '../observability/metrics'

/**
 * Bug A (2026-05-28) — supervisor's live runner set, pushed every ~10s via
 * the `session_inventory` agent-protocol message. Memory-only by design;
 * cleared on supervisor disconnect. `GET /api/sessions` folds this into each
 * row's `active` flag so the UI list shows sessions the supervisor is
 * actually hosting, independent of the per-bridge `sessions.status` column.
 */
export interface SessionInventoryEntry {
  session_id: string
  cli_kind: 'claude' | 'codex'
  project_dir: string
  pid: number | null
  started_at: string
  last_activity_at: string | null
  status: 'spawning' | 'running' | 'idle' | 'stopping'
  session_handle?: string
}

/**
 * fix/stop-the-bleed — supervisor spawn circuit-breaker state, pushed alongside
 * `session_inventory`. A non-empty array means the supervisor is REFUSING to
 * spawn CLIs for those repos. Prod 2026-07: the breaker latched open for four
 * days with NO hub-visible signal — zero CLI spawns while the hub reported
 * healthy. Surfacing it here (and on `GET /api/supervisors`) is what makes that
 * failure mode observable.
 */
export interface CircuitBreakerEntry {
  repo_path: string
  state: 'open' | 'half_open'
  opened_at: string
  failed_probes: number
  exhausted: boolean
  last_reason?: string | null
}

/**
 * fix/headless-autoupdate — loopback status-server health, pushed alongside
 * `session_inventory`. `healthy:false` = the supervisor is running WITHOUT a
 * /sup/status endpoint (bind failed, e.g. a zombie listener squatting on 9106),
 * so the tray and the owner's `:9106/sup/status` probe see nothing. Undefined =
 * pre-fix supervisor that doesn't report (treated as unknown, i.e. not degraded).
 */
export interface StatusServerHealth {
  healthy: boolean
  port?: number | null
  last_error?: string | null
}

interface SupervisorEntry {
  ws: ServerWebSocket<any>
  supervisorId: string
  userId: string
  apiKeyId: string
  state: string
  roots: string[]
  /** Phase 08 §15 — needed by the `supervisor.repo_inventory` handler when
   * upserting `pending_local_repos(user_id, hostname, project_dir)` rows. */
  hostname: string
  /** Bug A — most recent session_inventory push. Empty when supervisor
   *  hasn't sent one yet (pre-0.5.7 supervisor). */
  sessionInventory: SessionInventoryEntry[]
  sessionInventoryAt: string | null
  /** fix/stop-the-bleed — most recent circuit-breaker snapshot (empty = healthy). */
  circuitBreakers: CircuitBreakerEntry[]
  /** fix/headless-autoupdate — most recent status-server health (null = not reported). */
  statusServer: StatusServerHealth | null
  /** CORCH-02: the quota account this supervisor advertised in its hello (absent => null). */
  accountSlot?: string | null
  /** CORCH-02: hello max_concurrent (default 1). */
  maxConcurrent?: number
  /** Capabilities advertised in the hello (empty for supervisors that send none). */
  capabilities?: string[]
  pendingReqs: Map<string, { resolve: (v: any) => void; reject: (e: any) => void; timer: ReturnType<typeof setTimeout> }>
}

const supervisors = new Map<string, SupervisorEntry>() // supervisorId -> entry
const supervisorsByApiKey = new Map<string, string>()   // apiKeyId -> supervisorId

// ── Phase 08 §15/§16 — per-user inventory cache ────────────────────────────
// The most recent SupervisorRepoInventory the supervisor has uploaded, keyed
// by userId. Plan 005 reads this to resolve a session's canonical local_path
// at launch time and to suggest `clone-here` targets. Memory-only by design
// (matches §6 in-memory job state). Lost on hub restart → supervisor re-emits
// inventory on next connect.
export interface InventoryRepoEntry {
  local_path: string
  is_git_repo: boolean
  is_worktree: boolean
  worktree_parent_path: string | null
  git_remote: string | null
  git_origin_github: { owner: string; repo: string } | null
  /** Current branch on disk (null when detached / unknown / pre-0.5 supervisor). */
  branch?: string | null
  canonical?: boolean
}

/** One known local working tree for a given repo_key. */
export interface KnownLocalPath {
  local_path: string
  branch: string | null
  is_worktree: boolean
  canonical: boolean
}
export interface UserInventory {
  scanned_at: string
  supervisor_id: string
  repos: InventoryRepoEntry[]
  roots: string[]
}
const inventoryByUser = new Map<string, UserInventory>()

const repoScansByUser = new Map<string, Map<string, InventoryRepoEntry[]>>()

export function setUserInventory(userId: string, inv: UserInventory) {
  inventoryByUser.set(userId, inv)
  let scans = repoScansByUser.get(userId)
  if (!scans) repoScansByUser.set(userId, (scans = new Map()))
  scans.set(inv.supervisor_id, inv.repos)
}
/**
 * The latest repo scan of every host, not only the one that reported last. `preferSupervisorId`
 * goes last, so its answer wins where two hosts use one path for different repos.
 */
export function getUserRepoEntries(userId: string, preferSupervisorId?: string): InventoryRepoEntry[] {
  const scans = [...(repoScansByUser.get(userId) ?? [])]
  scans.sort(([a], [b]) => Number(a === preferSupervisorId) - Number(b === preferSupervisorId))
  return scans.flatMap(([, repos]) => repos)
}
/**
 * A run ended: stop counting its CLI until the host reports it again (its next push
 * does, if the CLI is in fact still running).
 */
export function forgetRunningCli(supervisorId: string, sessionId: string, projectDir: string): void {
  const entry = supervisors.get(supervisorId)
  if (!entry?.sessionInventory) return
  const dir = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  entry.sessionInventory = entry.sessionInventory.filter((s) => !(s.session_id === sessionId && dir(s.project_dir) === dir(projectDir)))
}
/** Every CLI the user's connected supervisors report as running, one row per session and directory. */
export function getUserRunningClis(userId: string): Array<{ session_id: string; repo_path: string; supervisor_id: string }> {
  const out: Array<{ session_id: string; repo_path: string; supervisor_id: string }> = []
  for (const [supervisor_id, e] of supervisors) {
    if (e.userId !== userId) continue
    for (const s of e.sessionInventory ?? []) {
      if (s.status !== 'stopping') out.push({ session_id: s.session_id, repo_path: s.project_dir, supervisor_id })
    }
  }
  return out
}
export function getUserInventory(userId: string): UserInventory | undefined {
  return inventoryByUser.get(userId)
}
/**
 * Look up the canonical local path the supervisor has reported for a given
 * `repo_key` (`github://owner/repo`). Resolution order (Bug fix 2026-05-28 —
 * sessions resolving to a worktree instead of the real clone):
 *
 *   1. An entry explicitly flagged `canonical && !is_worktree` — the primary
 *      checkout. This is the ONLY thing that should ever back a session's cwd
 *      when the real clone is present on disk.
 *   2. Otherwise (no canonical entry — e.g. user only has worktrees of the
 *      repo, or a pre-canonical-flag supervisor), prefer a NON-worktree entry
 *      whose path basename exactly equals the repo name (e.g. `…/remo-code`,
 *      never a suffixed worktree dir `…/remo-code-<slug>`).
 *   3. Otherwise return null — we will NOT silently pick an arbitrary worktree
 *      (`matches[0]`). A null tells the caller to fall back to the session's
 *      last-recorded `project_dir`, which is itself overwrite-guarded in the
 *      DAL to stay canonical.
 *
 * Never returns a worktree path when a canonical/primary candidate exists.
 */
export function resolveLocalPathForRepoKey(userId: string, repoKey: string): string | null {
  const inv = inventoryByUser.get(userId)
  if (!inv) return null
  const target = repoKey.toLowerCase()
  const repoName = target.split('/').pop() ?? ''
  const matches = inv.repos.filter((r) => {
    if (!r.git_origin_github) return false
    const k = `github://${r.git_origin_github.owner.toLowerCase()}/${r.git_origin_github.repo.toLowerCase()}`
    return k === target
  })
  if (matches.length === 0) return null

  // 1. Primary checkout: explicitly canonical AND not a worktree.
  const primary = matches.find((m) => m.canonical && !m.is_worktree)
  if (primary) return primary.local_path

  // 2. No canonical flag — prefer a non-worktree whose dir basename IS the repo
  //    name (the real clone dir), never a `<repo>-<slug>` worktree dir.
  const byBasename = matches.find(
    (m) => !m.is_worktree && basename(m.local_path).toLowerCase() === repoName,
  )
  if (byBasename) return byBasename.local_path

  // 3. No trustworthy canonical candidate — refuse to guess a worktree.
  return null
}

/** Last path segment, tolerant of both `/` and `\` separators. */
function basename(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : ''
}

/**
 * Return every known local working tree for a repo_key — used to populate the
 * Sidebar Launch dropdown so the user picks WHICH worktree/branch to run.
 *
 * Capped at MAX_KNOWN_LOCAL_PATHS to keep the UI bounded; the canonical entry
 * is always first when present.
 */
const MAX_KNOWN_LOCAL_PATHS = 20
export function getKnownLocalPathsForRepoKey(userId: string, repoKey: string): KnownLocalPath[] {
  const inv = inventoryByUser.get(userId)
  if (!inv) return []
  const target = repoKey.toLowerCase()
  const matches = inv.repos.filter((r) => {
    if (!r.git_origin_github) return false
    const k = `github://${r.git_origin_github.owner.toLowerCase()}/${r.git_origin_github.repo.toLowerCase()}`
    return k === target
  })
  if (matches.length === 0) return []
  const sorted = [...matches].sort((a, b) => {
    // canonical first, then non-worktree, then shorter path.
    const ac = a.canonical ? 0 : 1
    const bc = b.canonical ? 0 : 1
    if (ac !== bc) return ac - bc
    const aw = a.is_worktree ? 1 : 0
    const bw = b.is_worktree ? 1 : 0
    if (aw !== bw) return aw - bw
    return a.local_path.length - b.local_path.length
  })
  return sorted.slice(0, MAX_KNOWN_LOCAL_PATHS).map((r) => ({
    local_path: r.local_path,
    branch: r.branch ?? null,
    is_worktree: r.is_worktree,
    canonical: !!r.canonical,
  }))
}

export function registerSupervisor(args: {
  ws: ServerWebSocket<any>
  supervisorId: string
  userId: string
  apiKeyId: string
  roots: string[]
  hostname?: string
  accountSlot?: string | null
  maxConcurrent?: number
  capabilities?: string[]
}): SupervisorEntry {
  // Replace any existing
  const existing = supervisorsByApiKey.get(args.apiKeyId)
  if (existing) {
    const e = supervisors.get(existing)
    if (e && e.ws !== args.ws) {
      // Drain pending requests BEFORE closing the old socket so callers see a
      // structured rejection instead of an unresolved timeout. Each pending
      // entry owns its own setTimeout that must be cleared first.
      for (const [, p] of e.pendingReqs) {
        clearTimeout(p.timer)
        p.reject(new Error('supervisor_replaced'))
      }
      e.pendingReqs.clear()
      try { e.ws.close(4003, 'replaced') } catch {}
    }
  }
  const entry: SupervisorEntry = {
    ws: args.ws,
    supervisorId: args.supervisorId,
    userId: args.userId,
    apiKeyId: args.apiKeyId,
    state: 'idle',
    roots: args.roots,
    hostname: args.hostname ?? '',
    sessionInventory: [],
    sessionInventoryAt: null,
    circuitBreakers: [],
    statusServer: null,
    accountSlot: args.accountSlot ?? null,
    maxConcurrent: args.maxConcurrent ?? 1,
    capabilities: args.capabilities ?? [],
    pendingReqs: new Map(),
  }
  const isReplace = supervisors.has(args.supervisorId)
  supervisors.set(args.supervisorId, entry)
  supervisorsByApiKey.set(args.apiKeyId, args.supervisorId)
  if (!isReplace) wsConnections.inc({ role: 'supervisor' })
  return entry
}

/** MSESS: can this supervisor start and address an additional session by its handle? */
export function supportsSessionHandle(supervisorId: string): boolean {
  return supervisors.get(supervisorId)?.capabilities?.includes('session_handle') ?? false
}

export function unregisterSupervisor(supervisorId: string, ws?: ServerWebSocket<any>) {
  const entry = supervisors.get(supervisorId)
  if (!entry) return
  // Reconnect-race guard: when a supervisor reconnects, `registerSupervisor`
  // closes the prior socket. That close fires `handleAgentClose` →
  // `unregisterSupervisor` AFTER the new entry has already replaced the old
  // one in the map. If we unconditionally deleted by supervisorId, the stale
  // close would wipe the live entry, leaving the supervisor invisible to the
  // in-memory registry (`isSupervisorOnline` → false) even though the new WS
  // is fully connected and serving traffic. Compare ws identity so only the
  // *current* socket's close clears the entry.
  if (ws && entry.ws !== ws) return
  for (const [, p] of entry.pendingReqs) {
    clearTimeout(p.timer)
    p.reject(new Error('supervisor disconnected'))
  }
  supervisors.delete(supervisorId)
  supervisorsByApiKey.delete(entry.apiKeyId)
  wsConnections.dec({ role: 'supervisor' })
  setSupervisorState(supervisorId, 'offline').catch(() => {})
  broadcastToUser(entry.userId, { type: 'supervisor_update', supervisor_id: supervisorId, state: 'offline' })
}

export function getSupervisor(supervisorId: string) {
  return supervisors.get(supervisorId)
}

export function getSupervisorByApiKey(apiKeyId: string) {
  const id = supervisorsByApiKey.get(apiKeyId)
  return id ? supervisors.get(id) : undefined
}

export function isSupervisorOnline(supervisorId: string) {
  return supervisors.has(supervisorId)
}

export function listOnlineSupervisorIdsForUser(userId: string): string[] {
  const out: string[] = []
  for (const [id, e] of supervisors) if (e.userId === userId) out.push(id)
  return out
}

/** CORCH-02 (LD-Q12): online supervisors of the user that advertised an account_slot (others are never a quota target). */
export function listOnlineSlotSupervisorsForUser(
  userId: string,
): Array<{ supervisorId: string; accountSlot: string; maxConcurrent: number }> {
  const out: Array<{ supervisorId: string; accountSlot: string; maxConcurrent: number }> = []
  for (const [id, e] of supervisors) {
    if (e.userId === userId && e.accountSlot) out.push({ supervisorId: id, accountSlot: e.accountSlot, maxConcurrent: e.maxConcurrent ?? 1 })
  }
  return out
}

/**
 * v0.5.4 — push a rotated API key to every supervisor socket owned by this
 * user. Ownership is verified via the in-memory entry's `userId`, which is
 * written from the authenticated `auth` payload — only sockets that proved
 * ownership of `userId` at connect time receive the new plaintext. Returns
 * the number of sockets the message was delivered to. Best-effort: per-socket
 * send errors are swallowed (offline / closing supervisors will reconnect
 * with the old key and silently fail auth → user re-pastes through the UI).
 *
 * `onlyApiKeyIds` (cloud-host): when given, deliver ONLY to supervisors that
 * authenticated with one of those key ids. A user can run several hosts (the
 * tray app + purpose='host' keys, e.g. a Claude Code cloud session); rotating
 * one host's key must never overwrite another host's credential — two hosts on
 * one key evict each other (registerSupervisor closes the old socket 4003).
 */
export function pushKeyRotatedToUser(
  userId: string,
  newApiKey: string,
  keyId: string,
  opts: { onlyApiKeyIds?: string[] } = {},
): number {
  const only = opts.onlyApiKeyIds ? new Set(opts.onlyApiKeyIds) : null
  let delivered = 0
  for (const [, e] of supervisors) {
    if (e.userId !== userId) continue
    if (only && !only.has(e.apiKeyId)) continue
    try {
      e.ws.send(JSON.stringify({ type: 'key_rotated', new_api_key: newApiKey, key_id: keyId }))
      delivered++
    } catch {}
  }
  return delivered
}

let reqCounter = 0
function nextReqId() { return `req_${Date.now()}_${++reqCounter}` }

// Send a request and wait for matching op_result (by req_id).
export function sendRequest<T = any>(supervisorId: string, msg: Omit<HubToSupervisor, 'req_id'> & { req_id?: string }, timeoutMs = 30_000): Promise<T> {
  const entry = supervisors.get(supervisorId)
  if (!entry) return Promise.reject(new Error('supervisor offline'))
  const req_id = msg.req_id || nextReqId()
  const full = { ...msg, req_id }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      entry.pendingReqs.delete(req_id)
      reject(new Error('supervisor request timed out'))
    }, timeoutMs)
    entry.pendingReqs.set(req_id, { resolve, reject, timer })
    try {
      entry.ws.send(JSON.stringify(full))
    } catch (err) {
      clearTimeout(timer)
      entry.pendingReqs.delete(req_id)
      reject(err)
    }
  })
}

// Send fire-and-forget (no response expected)
export function sendToSupervisor(supervisorId: string, msg: HubToSupervisor) {
  const entry = supervisors.get(supervisorId)
  if (!entry) throw new Error('supervisor offline')
  entry.ws.send(JSON.stringify(msg))
}

// Resolve a pending request when supervisor sends a matching response
export function resolveRequest(supervisorId: string, reqId: string, payload: any) {
  const entry = supervisors.get(supervisorId)
  if (!entry) return false
  const p = entry.pendingReqs.get(reqId)
  if (!p) return false
  clearTimeout(p.timer)
  entry.pendingReqs.delete(reqId)
  p.resolve(payload)
  return true
}

export function rejectRequest(supervisorId: string, reqId: string, error: string) {
  const entry = supervisors.get(supervisorId)
  if (!entry) return false
  const p = entry.pendingReqs.get(reqId)
  if (!p) return false
  clearTimeout(p.timer)
  entry.pendingReqs.delete(reqId)
  p.reject(new Error(error))
  return true
}

// Update local state cache; persist to DB; push to user's browser clients.
export async function updateSupervisorState(supervisorId: string, state: string, currentRunId: string | null) {
  const entry = supervisors.get(supervisorId)
  if (entry) entry.state = state
  await setSupervisorState(supervisorId, state, currentRunId)
  if (entry) {
    broadcastToUser(entry.userId, {
      type: 'supervisor_update',
      supervisor_id: supervisorId,
      state,
      current_run_id: currentRunId,
    })
  }
}

export async function heartbeatSupervisor(supervisorId: string) {
  await touchSupervisor(supervisorId)
}

// ── Bug A (2026-05-28) — session_inventory storage + lookup ───────────────────

/**
 * Replace the cached session_inventory for a supervisor. Returns the set of
 * session_ids that changed (added, removed, or status-transitioned) vs. the
 * previous snapshot so callers can emit a targeted `session_inventory_changed`
 * broadcast instead of fanning every push at every subscriber.
 */
export function setSupervisorSessionInventory(
  supervisorId: string,
  sessions: SessionInventoryEntry[],
  scannedAt: string,
): { changedSessionIds: string[]; userId: string | null } {
  const entry = supervisors.get(supervisorId)
  if (!entry) return { changedSessionIds: [], userId: null }
  const prev = new Map(entry.sessionInventory.map((s) => [s.session_id, s] as const))
  const next = new Map(sessions.map((s) => [s.session_id, s] as const))
  const changed = new Set<string>()
  for (const [sid, s] of next) {
    const before = prev.get(sid)
    if (!before || before.status !== s.status || before.pid !== s.pid) changed.add(sid)
  }
  for (const sid of prev.keys()) {
    if (!next.has(sid)) changed.add(sid)
  }
  entry.sessionInventory = sessions
  entry.sessionInventoryAt = scannedAt
  return { changedSessionIds: Array.from(changed), userId: entry.userId }
}

/**
 * fix/stop-the-bleed — record the supervisor's circuit-breaker snapshot. Returns
 * the breakers that are NEWLY OPEN since the last push, so the caller alerts once
 * per trip instead of every 10s.
 *
 * Identity is `(repo_path, state, opened_at)` — NOT repo_path alone. A breaker
 * cycling open → half_open → open for the same repo is a RE-TRIP and must alert
 * again; keying on repo_path alone would keep it "already seen" forever. Only
 * `state === 'open'` entries are returned (half_open is a recovery step, not an
 * alarm).
 */
export function setSupervisorCircuitBreakers(
  supervisorId: string,
  breakers: CircuitBreakerEntry[],
): { newlyOpen: CircuitBreakerEntry[]; userId: string | null } {
  const entry = supervisors.get(supervisorId)
  if (!entry) return { newlyOpen: [], userId: null }
  const key = (b: CircuitBreakerEntry) => `${b.repo_path}|${b.state}|${b.opened_at}`
  const before = new Set(entry.circuitBreakers.map(key))
  const newlyOpen = breakers.filter((b) => b.state === 'open' && !before.has(key(b)))
  entry.circuitBreakers = breakers
  return { newlyOpen, userId: entry.userId }
}

/** Current circuit-breaker snapshot for a supervisor (empty = healthy/unknown). */
export function getSupervisorCircuitBreakers(supervisorId: string): CircuitBreakerEntry[] {
  return supervisors.get(supervisorId)?.circuitBreakers ?? []
}

/**
 * fix/headless-autoupdate — record the supervisor's status-server health.
 * Returns `newlyDegraded:true` on the transition healthy/unknown → unhealthy, so
 * the caller can log it ONCE per trip instead of every 10s.
 */
export function setSupervisorStatusServer(
  supervisorId: string,
  health: StatusServerHealth | undefined,
): { newlyDegraded: boolean } {
  const entry = supervisors.get(supervisorId)
  if (!entry || !health) return { newlyDegraded: false }
  const wasDegraded = entry.statusServer?.healthy === false
  entry.statusServer = health
  return { newlyDegraded: !health.healthy && !wasDegraded }
}

/** Current status-server health (null = pre-fix supervisor / not yet reported). */
export function getSupervisorStatusServer(supervisorId: string): StatusServerHealth | null {
  return supervisors.get(supervisorId)?.statusServer ?? null
}

/**
 * Set of session_ids currently reported as live by any of the user's online
 * supervisors. Used by `GET /api/sessions` to mark rows `active=true`.
 */
/**
 * Supervisors that are CONNECTED **and have pushed `session_inventory` at least once
 * since this hub process booted** (`sessionInventoryAt != null`), with the live
 * session set each one just reported.
 *
 * This is POSITIVE KNOWLEDGE, and it is the only basis on which the stale-run
 * backstop (`hub/src/sessions/stale-run-reaper.ts`) may reap: for these supervisors —
 * and ONLY these — "your session is absent from your inventory" actually proves the
 * session is gone. A supervisor that is connected but has not yet pushed (a hub that
 * just restarted; inventory arrives ~10s later) contributes NOTHING here, so its runs
 * are untouchable. An empty result means the hub knows nothing yet and the sweep must
 * be a NO-OP. Absence of evidence is not evidence of absence.
 *
 * Disconnected supervisors are deliberately absent: their open runs are already closed
 * by `finalizeOpenRunsForSupervisor` on socket close.
 */
export function getInventoriedSupervisors(): Array<{ supervisorId: string; liveSessionIds: string[] }> {
  const out: Array<{ supervisorId: string; liveSessionIds: string[] }> = []
  for (const [supervisorId, e] of supervisors) {
    if (e.sessionInventoryAt == null) continue // connected, but has never pushed → unknown
    out.push({ supervisorId, liveSessionIds: e.sessionInventory.map((s) => s.session_id) })
  }
  return out
}

/**
 * Connected supervisors for `(userId, hostname)` that have pushed
 * `session_inventory` within `maxAgeMs`, with the live session set each
 * reported. Same positive-knowledge rule as `getInventoriedSupervisors`: a
 * supervisor that never pushed, or stopped pushing, contributes nothing, so an
 * empty result means "unknown", never "nothing is alive". Used by the
 * dead-session reaper to prove a channel's CLI is gone.
 */
export function getFreshInventoryForHost(
  userId: string,
  hostname: string,
  maxAgeMs: number,
  now: number = Date.now(),
): Array<{ supervisorId: string; liveSessionIds: Set<string> }> {
  const host = hostname.trim().toLowerCase()
  const out: Array<{ supervisorId: string; liveSessionIds: Set<string> }> = []
  if (!host) return out
  for (const [supervisorId, e] of supervisors) {
    if (e.userId !== userId) continue
    if ((e.hostname ?? '').trim().toLowerCase() !== host) continue
    if (e.sessionInventoryAt == null) continue
    const at = Date.parse(e.sessionInventoryAt)
    if (!Number.isFinite(at) || now - at > maxAgeMs) continue
    out.push({ supervisorId, liveSessionIds: new Set(e.sessionInventory.map((s) => s.session_id)) })
  }
  return out
}

export function getActiveSessionIdsForUser(userId: string): Set<string> {
  const out = new Set<string>()
  for (const [, e] of supervisors) {
    if (e.userId !== userId) continue
    for (const s of e.sessionInventory) out.add(s.session_id)
  }
  return out
}

/**
 * Look up which supervisor (if any) is currently hosting a given session id.
 * Used by the idle-teardown path to route `session.stop`/`shutdown` to the
 * owning supervisor when subscriber count drops to zero.
 */
export function findSupervisorForSession(sessionId: string): { supervisorId: string; userId: string } | null {
  for (const [supId, e] of supervisors) {
    if (e.sessionInventory.some((s) => s.session_id === sessionId)) {
      return { supervisorId: supId, userId: e.userId }
    }
  }
  return null
}

export { listSupervisorsForUser }

/**
 * B4 (obs): snapshot of every supervisor currently in the in-memory registry.
 * "Online" = the supervisor's WS is currently registered. Presence in this
 * map IS the liveness signal; `lastSeenAt = now()` for online entries.
 * Used only by /healthz/deep.
 */
export function listSupervisors(): Array<{ id: string; online: boolean; lastSeenAt: number }> {
  const now = Date.now()
  const out: Array<{ id: string; online: boolean; lastSeenAt: number }> = []
  for (const [id] of supervisors) {
    out.push({ id, online: true, lastSeenAt: now })
  }
  return out
}
