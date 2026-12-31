/**
 * Revanote batch coalescer (feat/revanote-batch-dispatch).
 *
 * Sequential per-annotation dispatch (`dispatcher.ts` `dispatchAnnotationRow`)
 * cannot produce "all comments of one Revanote run fixed in ONE PR": the shared
 * pipeline (`hub/src/dispatch/pipeline.ts` `onSessionReply`) only releases the
 * next queued token once the CURRENT one finalizes
 * (`finalizeAnnotationReply` in `run-lifecycle.ts`), so N comments dispatched
 * one at a time become N separate agent turns / branches / PRs.
 *
 * DECISION LOCKED: coalescing is keyed ONLY on `payload_raw.batch_id` (present
 * on 3/88 sampled prod annotations at design time; where present it correctly
 * grouped a burst). No other grouping key (page_url, received_at proximity,
 * etc.) is invented here — a burst without `batch_id` stays on the single-
 * annotation path unchanged (`dispatcher.ts`'s existing behaviour).
 *
 * Design:
 *   - `dispatcher.ts` short-circuits a batch-carrying annotation BEFORE
 *     building a prompt or calling `dispatch()` — it stays `status='pending'`.
 *   - This module's `sweepBatchDispatch` is a boot-started poll loop
 *     (`startBatchSweep`, default every `REMO_REVANOTE_BATCH_POLL_MS`) that is
 *     FULLY DB-STATE-DRIVEN: every tick re-reads `annotations` for pending,
 *     `batch_id`-carrying rows, groups them by (user_id, batch_id, resolved
 *     target session), and dispatches a group once no NEW arrival has landed
 *     for `REMO_REVANOTE_BATCH_DEBOUNCE_MS` (measured from the group's latest
 *     `received_at`). No per-batch timer state and no buffering of annotation
 *     CONTENT in memory — a hub restart loses nothing: the next tick re-derives
 *     the same due-set straight from the DB.
 *   - A dispatched batch sends ONE prompt (`prompt.ts`
 *     `renderBatchAnnotationPrompt`) covering every member, through the SAME
 *     shared dispatch pipeline + gate list as a single annotation, under ONE
 *     `token` scoped `batch:<userId>:<sessionId>:<mappingId>:<batch_id>` (qcfix/batch-claim,
 *     C3 — a raw batch_id alone collides once one batch_id splits into several
 *     per-session/per-mapping groups, or repeats across users; the `batch:`
 *     prefix also keeps it disjoint from a single-annotation token, which is a
 *     bare annotation UUID). `inFlightBatches` is the only in-memory state —
 *     small per-in-flight-turn bookkeeping (member annotation/run ids), not an
 *     annotation-content buffer, and lost on restart exactly like the
 *     pipeline's own `activeBySession` hook (no dispatch path survives a hub
 *     restart mid-turn today).
 *   - Finalize re-uses `run-lifecycle.ts` `finalizeAnnotationReply` UNCHANGED,
 *     once per member, by rebuilding a single-annotation envelope string per
 *     item (`result-schema.ts` `envelopeForBatchItem`) — same commit-verify
 *     gate, same DB writes, same callback shape as the non-batched path, for
 *     every member.
 *   - Late arrivals sharing a batch_id AFTER a group has already dispatched
 *     form a NEW group next tick (they're still `pending`, and the dispatched
 *     members are no longer `pending`) — a fresh dispatch, never appended to
 *     an in-flight turn.
 */
import { randomUUID } from 'node:crypto'
import { sql } from '../db/postgres.ts'
import {
  type AnnotationRow,
  type RevanoteMapping,
  parkAnnotationOfflineIfPending,
  expireParkedAnnotation,
  recordDispatchIfDispatched,
  failAnnotationIfDispatched,
  insertAnnotationRun,
  updateAnnotationRun,
  claimAnnotationsAtSend,
  bindAnnotationRun,
  failAnnotationIfPending,
} from '../db/revanote-dal.ts'
import { getGraceBuffer } from '../dispatch/grace.ts'
import { getChannel, broadcastRevanoteEvent, broadcastToSubscribers } from '../ws/registry.ts'
import { insertMessage } from '../db/dal.ts'
import { renderBatchAnnotationPrompt } from './prompt.ts'
import { parseRevanoteBatchOutput, envelopeForBatchItem, ENVELOPE_RE, extractDispatchId } from './result-schema.ts'
import { finalizeAnnotationReply } from './run-lifecycle.ts'
import { dispatch, isTokenLiveAnywhere, type DispatchRequest, type PipelineDeps, type RunStore } from '../dispatch/pipeline.ts'
import { thresholdGate, dailyCostCapGate, dailyTokenCapGate, sessionInjectRateGate } from '../dispatch/gates.ts'
import { automationKillSwitchGate } from '../dispatch/automation-controls.ts'
import { sharedTreeGate } from '../sessions/shared-tree.ts'
import { ensureSessionOnline } from '../dispatch/spawn-on-error.ts'
import {
  resolveMappingAndSession,
  revanoteBudgetGate,
  getUserTimezone,
  enqueueRejectionCallback,
  dispatchPendingAnnotation,
} from './dispatcher.ts'

function positiveIntEnv(name: string, fallback: number): number {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/** Debounce window from the LATEST arrival of a given batch_id. Default 30s. */
export function batchDebounceMs(): number {
  return positiveIntEnv('REMO_REVANOTE_BATCH_DEBOUNCE_MS', 30_000)
}

/** Sweep cadence. Default 5s (well under the debounce window). */
export function batchPollMs(): number {
  return positiveIntEnv('REMO_REVANOTE_BATCH_POLL_MS', 5_000)
}

/**
 * Grace before a 'pending' NON-batch annotation that nothing in memory owns is
 * re-dispatched by the sweep. Default 2min (a fresh annotation is dispatched by
 * the webhook immediately; this only has to outlast that hand-off).
 */
export function pendingRedispatchMs(): number {
  return positiveIntEnv('REMO_REVANOTE_PENDING_REDISPATCH_MS', 120_000)
}

/**
 * Separate ceiling for a batch turn's finalize hook (both the narration
 * timeout AND the silent-hook reap ceiling — see `pipeline.ts`
 * `finalizeTimeoutMs`/`hookMaxMs`). A batch turn does N comments' worth of
 * branch/PR/CI/merge/redeploy work in one turn, so it legitimately runs far
 * longer than a single annotation's default 20min `REVANOTE_FINALIZE_TIMEOUT_MS`.
 * Default 2h.
 */
export function batchRunMaxMs(): number {
  return positiveIntEnv('REMO_REVANOTE_BATCH_RUN_MAX_MS', 7_200_000)
}

/** Dispatch token / inFlightBatches key for one batch group (see dispatchBatch). */
function batchToken(userId: string, sessionId: string, mappingId: string | null | undefined, rawBatchId: string): string {
  return `batch:${userId}:${sessionId}:${mappingId ?? 'no-mapping'}:${rawBatchId}`
}

function batchIdOf(ann: AnnotationRow): string | null {
  const v = (ann.payload_raw as any)?.batch_id
  return typeof v === 'string' && v !== '' ? v : null
}

interface BatchMember {
  annotationId: string
  externalId: string
  runId: string
  startedAt: number
}

interface InFlightBatch {
  userId: string
  sessionId: string
  /**
   * This turn's generation id: stated in the prompt and echoed by the reply
   * envelope. A reply carrying any other id is not this turn's. Empty until
   * `send()` mints it (a seeded/test entry that never sent has none).
   */
  dispatchId: string
  members: BatchMember[]
  /**
   * Every annotation id this turn owns (or, while the send is still claiming,
   * is ABOUT to own). Registered BEFORE the claim UPDATE so a retry that
   * observes the committed 'dispatched' status can already see the batch as
   * live — `members` is only filled after the per-member run inserts.
   */
  claimedIds: Set<string>
}

/**
 * token (batch_id) -> in-flight bookkeeping. Small, per-in-flight-turn ids
 * only (never annotation content) — see module doc comment.
 */
const inFlightBatches = new Map<string, InFlightBatch>()

let sweeping = false

/**
 * Boot-started poll loop entry point. Fully DB-state-driven — see module doc
 * comment. Re-entrancy-guarded so an overlapping tick (a slow prior sweep) is
 * a no-op rather than a duplicate dispatch.
 */
export async function sweepBatchDispatch(
  now: number = Date.now(),
): Promise<{ dispatched: number; redispatched: number }> {
  if (sweeping) return { dispatched: 0, redispatched: 0 }
  sweeping = true
  try {
    const { dispatched } = await runSweepOnce(now)
    const redispatched = await redispatchStalePending(now)
    return { dispatched, redispatched }
  } finally {
    sweeping = false
  }
}

/**
 * DB-driven recovery for a queued NON-batch annotation. Its waiter lives only in
 * the pipeline's memory and the row stays 'pending', so a hub restart (or any
 * path that drops the waiter) strands it forever. Every tick, re-dispatch
 * 'pending' non-batch rows older than the grace that NOTHING in memory owns
 * (`isTokenLiveAnywhere`). Rows parked offline (`skip_reason='session_offline'`)
 * keep their own replay path and are excluded. The send-time claim is a DB CAS,
 * so even a racing dispatch can never double-send.
 */
/**
 * Per-row failure bookkeeping for the stale-pending sweep (in-memory, small:
 * ids + counters). A row that throws every tick used to sit in the 25-row
 * window forever (head-of-line); now it backs off exponentially and, after
 * `REDISPATCH_MAX_ATTEMPTS` throws, is failed with a callback so it is visible.
 */
const REDISPATCH_MAX_ATTEMPTS = 5
const redispatchFailures = new Map<string, { attempts: number; nextAt: number }>()

async function redispatchStalePending(now: number): Promise<number> {
  const cutoff = new Date(now - pendingRedispatchMs())
  const rows = await sql<AnnotationRow[]>`
    SELECT * FROM annotations
     WHERE status = 'pending'
       AND NULLIF(payload_raw->>'batch_id','') IS NULL
       AND received_at < ${cutoff}
     ORDER BY received_at ASC
     LIMIT 25
  `
  let n = 0
  for (const ann of rows) {
    if (batchIdOf(ann)) continue
    if (isTokenLiveAnywhere(ann.id)) continue
    // A row parked offline is owned by its grace entry (replayed on reconnect).
    // With NO grace entry (hub restart wiped the in-memory buffer) it is
    // eligible again: online => dispatch, still offline => re-park once.
    if (ann.skip_reason === 'session_offline' && getGraceBuffer().has(ann.id)) continue
    const fail = redispatchFailures.get(ann.id)
    if (fail && now < fail.nextAt) continue
    // A returned `failed` outcome counts against the cap exactly like a throw
    // (the counter is never reset by one) -- otherwise a row whose every attempt
    // returns `failed` (send-time failure, lost claim) retries forever.
    let failure: string | null = null
    try {
      const out = await dispatchPendingAnnotation(ann.id)
      if (out.status === 'failed') {
        failure = `dispatch_failed: ${out.skip_reason ?? 'unknown'}`
        console.error(`[revanote.batch] pending re-dispatch returned failed annotation=${ann.id}: ${out.skip_reason}`)
      } else {
        redispatchFailures.delete(ann.id)
        if (out.status === 'dispatched' || out.status === 'queued') n++
      }
    } catch (err: any) {
      console.error(`[revanote.batch] pending re-dispatch failed annotation=${ann.id}: ${err?.message ?? err}`)
      failure = `redispatch_failed: ${err?.message ?? err}`
    }
    if (failure) {
      const attempts = (fail?.attempts ?? 0) + 1
      if (attempts >= REDISPATCH_MAX_ATTEMPTS) {
        redispatchFailures.delete(ann.id)
        if (await failAnnotationIfPending(ann.id, failure, ann.session_id)) {
          broadcastRevanoteEvent(ann.user_id, { type: 'revanote_skipped', annotation_id: ann.id, skip_reason: failure })
          void enqueueRejectionCallback(ann, 'agent_send_failed', failure)
        }
      } else {
        redispatchFailures.set(ann.id, { attempts, nextAt: now + pendingRedispatchMs() * 2 ** (attempts - 1) })
      }
    }
  }
  return n
}

async function runSweepOnce(now: number): Promise<{ dispatched: number }> {
  const rows = await sql<AnnotationRow[]>`
    SELECT * FROM annotations
     WHERE status = 'pending'
       AND NULLIF(payload_raw->>'batch_id','') IS NOT NULL
     ORDER BY received_at ASC
  `
  if (rows.length === 0) return { dispatched: 0 }

  // Group by (user_id, batch_id).
  const groups = new Map<string, AnnotationRow[]>()
  for (const r of rows) {
    const bid = batchIdOf(r)
    if (!bid) continue
    const key = `${r.user_id}\0${bid}`
    const list = groups.get(key) ?? []
    list.push(r)
    groups.set(key, list)
  }

  const debounce = batchDebounceMs()
  let dispatched = 0

  for (const [key, members] of groups) {
    const userId = key.split('\0')[0]

    // Resolve mapping+session per member. A member that can't resolve a
    // target fails immediately (mirrors the single-dispatch no_target path)
    // and is excluded — a stuck unmappable annotation must never hold the
    // rest of the batch hostage.
    const resolved: Array<{ ann: AnnotationRow; mapping: RevanoteMapping | null; sessionId: string }> = []
    for (const ann of members) {
      const { mapping, sessionId } = await resolveMappingAndSession(userId, ann)
      if (!sessionId) {
        const reason = mapping ? 'session_not_found_for_repo' : 'no_mapping_for_host'
        // CAS on 'pending': a row another path already claimed/resolved keeps its state.
        if (!(await failAnnotationIfPending(ann.id, reason, null))) continue
        broadcastRevanoteEvent(userId, { type: 'revanote_skipped', annotation_id: ann.id, skip_reason: reason })
        void enqueueRejectionCallback(ann, 'no_target', reason)
        continue
      }
      resolved.push({ ann, mapping, sessionId })
    }
    if (resolved.length === 0) continue

    // Sub-group by resolved target session AND by mapping (qcfix/batch-claim,
    // C5) — "same batch_id + user + target session" per spec is not enough on
    // its own: prod runs ~23 client sites, each with its OWN mapping/trust
    // config, all sharing ONE session, so a session-only split can still put
    // members from an UNTRUSTED site and a TRUSTED site in the same dispatched
    // batch. `renderBatchAnnotationPrompt` derives its single deploy
    // trust/strategy from ONE member — every member of a dispatched batch must
    // therefore share exactly one mapping.
    const bySessionAndMapping = new Map<string, typeof resolved>()
    for (const r of resolved) {
      const key = `${r.sessionId}\0${r.mapping?.id ?? 'no-mapping'}`
      const list = bySessionAndMapping.get(key) ?? []
      list.push(r)
      bySessionAndMapping.set(key, list)
    }

    for (const group of bySessionAndMapping.values()) {
      const sessionId = group[0].sessionId
      const latest = Math.max(...group.map((g) => new Date(g.ann.received_at as any).getTime()))
      if (now - latest < debounce) continue // still debouncing — a newer arrival extends the window
      // Already parked in grace for a session that is STILL offline: re-dispatching
      // would only re-park (and burn ensureOnline/gates) every tick. Online again
      // => dispatch (the stale grace entry's lapse is CAS-guarded).
      const token = batchToken(userId, sessionId, group[0].mapping?.id, batchIdOf(group[0].ann)!)
      if (getChannel(sessionId) == null && getGraceBuffer().has(token)) continue
      await dispatchBatch(userId, sessionId, group)
      dispatched++
    }
  }

  return { dispatched }
}

/**
 * The CURRENT pending members of one dispatch group -- same (user, session,
 * mapping, batch_id) the sweep groups by -- read from the DB at call time.
 * Used by the grace replay so a member that arrived after the group was parked
 * is included in the replayed turn.
 */
async function gatherPendingBatchGroup(
  userId: string,
  sessionId: string,
  mappingId: string | null | undefined,
  rawBatchId: string,
): Promise<Array<{ ann: AnnotationRow; mapping: RevanoteMapping | null; sessionId: string }>> {
  const rows = await sql<AnnotationRow[]>`
    SELECT * FROM annotations
     WHERE status = 'pending'
       AND user_id = ${userId}
       AND NULLIF(payload_raw->>'batch_id','') IS NOT NULL
       AND payload_raw->>'batch_id' = ${rawBatchId}
     ORDER BY received_at ASC
  `
  const out: Array<{ ann: AnnotationRow; mapping: RevanoteMapping | null; sessionId: string }> = []
  for (const ann of rows) {
    if (batchIdOf(ann) !== rawBatchId) continue
    const { mapping, sessionId: sid } = await resolveMappingAndSession(userId, ann)
    if (sid !== sessionId || (mapping?.id ?? null) !== (mappingId ?? null)) continue
    out.push({ ann, mapping, sessionId: sid })
  }
  return out
}

async function dispatchBatch(
  userId: string,
  sessionId: string,
  group: Array<{ ann: AnnotationRow; mapping: RevanoteMapping | null; sessionId: string }>,
): Promise<void> {
  // qcfix/r2-claim-at-send (supersedes qcfix/batch-claim's pre-dispatch claim,
  // which closed F2/F4 but opened R2-1: claiming BEFORE dispatch() admitted
  // this group past the per-session queue stranded a merely-QUEUED batch at a
  // claimed-but-never-sent state across a hub restart). The claim — and the
  // prompt build, and the per-member run rows — now all happen inside `send`
  // below, immediately before the WS push, using ONLY the ids actually
  // claimed there. `group` here is every RESOLVED candidate, not yet owned by
  // anyone; the token is deterministic (doesn't depend on the claim result)
  // so it stays stable across open()/send()/finalize.
  const rawBatchId = batchIdOf(group[0].ann)!
  // qcfix/batch-claim (C3, widened for C5): the dispatch token (and the
  // `inFlightBatches` map key) must be unique per DISPATCHED GROUP, not just
  // per (userId, sessionId, batch_id) — a raw batch_id alone collides across
  // the split this sweep just performed (one batch_id can legitimately split
  // into several per-session groups, AND — per the C5 mapping sub-group above
  // — several per-mapping groups within the SAME session), and across
  // different users. Including the mapping id keeps two mapping groups of the
  // same batch_id+session from colliding the way session-only scoping still
  // would. The `batch:` prefix also guarantees this can never collide with a
  // single-annotation dispatch's token (an annotation's own UUID `id`, no
  // prefix).
  const batchId = batchToken(userId, sessionId, group[0]?.mapping?.id, rawBatchId)
  const tz = await getUserTimezone(userId)

  // Populated by `send()` once it knows which members it actually claimed —
  // read by the post-dispatch 'dispatched' handling below (markSkipped fires
  // BEFORE send/claim and always applies to the whole resolved `group`).
  let claimedAnns: AnnotationRow[] = []
  // This call's own in-flight reservation (set in send()); markFailed acts on it only.
  let mineRef = null as InFlightBatch | null

  const store: RunStore = {
    // No DB writes here — the real claim + per-member run rows happen in
    // send() (immediately before the WS push), so open() just hands back the
    // deterministic token. Firing this before the claim would commit run rows
    // for members another caller ends up owning.
    async open(_req) {
      return batchId
    },
    async markSkipped(_token, reason) {
      // A shared-tree refusal is another session using the repo, not a budget.
      const isBusy = reason === 'session_busy' || reason.startsWith('shared_tree')
      for (const { ann } of group) {
        // CAS on 'pending': a member a winning single dispatch already
        // claimed/resolved must keep its state, and gets no rejection callback.
        if (!(await failAnnotationIfPending(ann.id, reason, sessionId))) continue
        broadcastRevanoteEvent(userId, { type: 'revanote_skipped', annotation_id: ann.id, skip_reason: reason })
        void enqueueRejectionCallback(ann, isBusy ? 'session_busy' : 'budget_threshold', reason)
      }
    },
    async onFinalize(token, content) {
      await finalizeBatchReply(token, content)
    },
    async markStopped(token, reason) {
      const batch = mineRef
      for (const id of batch?.claimedIds ?? []) {
        if (!(await failAnnotationIfDispatched(id, reason))) continue
        const member = batch?.members.find((m) => m.annotationId === id)
        if (member) {
          await updateAnnotationRun(member.runId, { status: 'cancelled', error: reason, finished_at: new Date() })
        }
        const ann = group.find((g) => g.ann.id === id)?.ann
        if (ann) await enqueueRejectionCallback(ann, reason, 'The owner stopped this run before it finished.')
      }
      if (batch && inFlightBatches.get(token) === batch) inFlightBatches.delete(token)
    },
    async markFailed(token, errMsg) {
      if (errMsg === 'session_offline') {
        // Offline detected BEFORE the claim: nothing was claimed, rows are
        // still 'pending' (the sweep / offline replay re-dispatches them).
        return
      }
      if (errMsg === 'already_claimed') {
        // Every member was already claimed by another caller (a racing
        // forceSingle retry, or an overlapping sweep tick that beat us to
        // it) — no run rows were ever created for this attempt. That other
        // caller owns their fate; nothing to mark here. (send() already dropped
        // only its OWN reservation; the winner's entry under this token stays.)
        return
      }
      // Fail ONLY the ids THIS send() call claimed (`mineRef`), never whatever
      // another concurrent dispatch registered under the same token.
      const batch = mineRef
      for (const id of batch?.claimedIds ?? []) {
        if (!(await failAnnotationIfDispatched(id, `agent_send_failed: ${errMsg}`))) continue
        const member = batch?.members.find((m) => m.annotationId === id)
        if (member) {
          await updateAnnotationRun(member.runId, {
            status: 'failed', error: `agent_send: ${errMsg}`, finished_at: new Date(),
          })
        }
        const ann = group.find((g) => g.ann.id === id)?.ann
        if (ann) await enqueueRejectionCallback(ann, 'agent_send_failed', errMsg)
      }
      if (batch && inFlightBatches.get(token) === batch) inFlightBatches.delete(token)
    },
    // Generation binding (see dispatcher.ts): the envelope must echo THIS
    // turn's dispatch id; a missing/different one is "not mine" -- the hook
    // stays armed and the reply is dropped, never applied to these members.
    shouldFinalize(content) {
      if (!ENVELOPE_RE.test(content)) return false
      const echoed = extractDispatchId(content)
      const mine = mineRef?.dispatchId
      if (mine && echoed === mine) return true
      console.warn(
        `[revanote.batch] reply dropped: dispatch_id ${echoed ? `"${echoed}"` : '(missing)'} is not batch=${mine ?? '(unsent)'} ` +
          `session=${sessionId}`,
      )
      return false
    },
  }

  const ceilingMs = batchRunMaxMs()
  const deps: PipelineDeps = {
    gates: [automationKillSwitchGate, sharedTreeGate, thresholdGate, dailyCostCapGate, dailyTokenCapGate, sessionInjectRateGate, revanoteBudgetGate(userId, tz)],
    store,
    finalizeTimeoutMs: ceilingMs,
    hookMaxMs: ceilingMs,
    isOnline: (req) => getChannel(req.sessionId) != null,
    ensureOnline: (req) => ensureSessionOnline(req.userId, req.sessionId, { useSessionSkipPermissions: true }),
    // Re-gather the batch's CURRENT pending members: the captured `group` is
    // frozen at park time, and the grace dedupe (one entry per token) drops any
    // later arrival of the same batch_id -- replaying the captured list would
    // send Q1 alone and ship Q2 later as a second turn / second PR.
    replay: async () => {
      const current = await gatherPendingBatchGroup(userId, sessionId, group[0].mapping?.id, rawBatchId)
      if (current.length === 0) return
      await dispatchBatch(userId, sessionId, current)
    },
    onParkExpire: async () => {
      for (const { ann } of group) {
        // CAS on the parked state: a member since claimed/dispatched/resolved
        // keeps its state and gets no (false) target_offline callback.
        if (!(await expireParkedAnnotation(ann.id))) continue
        void enqueueRejectionCallback(ann, 'target_offline', 'target_offline_expired')
      }
    },
    // SEND-TIME CLAIM (qcfix/r2-claim-at-send, R2-1): claim every member of
    // `group` right here — for BOTH a first dispatch and a promoted queue
    // re-dispatch (dispatch() calls this same fn either way), so a merely
    // queued batch never reaches this claim and stays 'pending'. Filter down
    // to only what THIS call actually claims (a race may already own some or
    // all members); the prompt sent covers ONLY the claimed subset — never a
    // member this call didn't win.
    send: async (req) => {
      // Channel BEFORE the claim: a null lookup after the claim would strand the
      // members 'dispatched' with no run. Offline here => nothing claimed, rows
      // stay 'pending' and the existing session_offline path handles them.
      const channel = getChannel(req.sessionId)
      if (!channel) throw new Error('session_offline')
      // Liveness must be visible BEFORE the claim commits: once the UPDATE
      // lands the rows read 'dispatched', and a retry in the gap before the
      // run inserts finish would otherwise see no live owner and double-send.
      // Reserve under the batch token first (never clobber an existing entry);
      // `release` only drops OUR reservation.
      const mine: InFlightBatch = {
        userId,
        sessionId,
        dispatchId: randomUUID(),
        members: [],
        claimedIds: new Set(group.map((g) => g.ann.id)),
      }
      mineRef = mine
      if (!inFlightBatches.has(batchId)) inFlightBatches.set(batchId, mine)
      const release = () => {
        if (inFlightBatches.get(batchId) === mine) inFlightBatches.delete(batchId)
      }
      let claimedIds: Set<string>
      try {
        claimedIds = new Set(await claimAnnotationsAtSend(group.map((g) => g.ann.id)))
      } catch (err) {
        release()
        throw err
      }
      const claimed = group.filter((g) => claimedIds.has(g.ann.id))
      if (claimed.length === 0) {
        release()
        throw new Error('already_claimed')
      }
      mine.claimedIds = new Set(claimed.map((g) => g.ann.id))
      // Never evict another dispatch's entry registered under the same token.
      if (!inFlightBatches.has(batchId)) inFlightBatches.set(batchId, mine)

      // From here on a throw leaves the reservation in place so markFailed can
      // still see (and terminalize) the claimed ids.
      claimedAnns = claimed.map((g) => g.ann)
      const promptBody = renderBatchAnnotationPrompt({
        items: claimed.map((g) => ({ annotation: g.ann, mapping: g.mapping })),
        dispatchId: mine.dispatchId,
      })
      const storedContent = `[revanote: batch of ${claimedAnns.length}]\n\n${promptBody}`
      req.prompt = promptBody

      for (const ann of claimedAnns) {
        const run = await insertAnnotationRun({ annotation_id: ann.id, user_id: userId, session_id: sessionId })
        // Generation binding: the member's finalize CAS keys on this run id.
        await bindAnnotationRun(ann.id, run.id)
        mine.members.push({
          annotationId: ann.id,
          externalId: ann.annotation_id_external,
          runId: run.id,
          startedAt: Date.now(),
        })
      }

      const msg = await insertMessage(req.sessionId, 'user', storedContent)
      broadcastToSubscribers(req.sessionId, { type: 'message', session_id: req.sessionId, message: msg })
      channel.ws.send(
        JSON.stringify({ type: 'user_message', id: msg.id, content: req.prompt, ts: msg.created_at }),
      )
    },
  }

  const req: DispatchRequest = { userId, sessionId, token: batchId, prompt: '' }
  const outcome = await dispatch(req, deps)

  switch (outcome.kind) {
    case 'dispatched':
      for (const ann of claimedAnns) {
        // CAS on 'dispatched': a reply that already finalized the row is not regressed.
        if (!(await recordDispatchIfDispatched(ann.id, { session_id: sessionId, dispatched_at: new Date() }))) continue
        broadcastRevanoteEvent(userId, {
          type: 'revanote_dispatched',
          annotation_id: ann.id,
          run_id: outcome.runId,
          session_id: sessionId,
          dispatched_at: new Date().toISOString(),
        })
      }
      return
    case 'parked_offline':
      for (const { ann } of group) {
        // CAS on 'pending': a member a retry claimed in between is not reverted.
        if (!(await parkAnnotationOfflineIfPending(ann.id, sessionId))) continue
        broadcastRevanoteEvent(userId, {
          type: 'revanote_skipped', annotation_id: ann.id, skip_reason: 'session_offline',
        })
      }
      return
    // 'queued' / 'dropped_busy' / 'skipped' / 'failed' are already fully
    // handled by the pipeline calling store.markSkipped/markFailed above.
    default:
      return
  }
}

/**
 * Read-only (qcfix/r2-claim-at-send, R2-2): is `annotationId` a member of a
 * currently in-flight batch turn? Returns the owning session + dispatch token
 * so a retry endpoint can check `pipeline.isTokenLive` against it before
 * resetting the row to 'pending'. `inFlightBatches` is in-memory and cleared
 * on restart exactly like the pipeline's own active-hook/waiter maps, so a
 * genuinely stranded (post-restart) row correctly reports not-live here too.
 */
export function isAnnotationLiveInBatch(annotationId: string): { sessionId: string; token: string } | null {
  for (const [token, batch] of inFlightBatches) {
    if (batch.claimedIds.has(annotationId)) {
      return { sessionId: batch.sessionId, token }
    }
  }
  return null
}

/**
 * Finalize a batch turn's reply. Parses the `annotations[]` envelope and
 * re-runs the UNCHANGED single-annotation finalize (`finalizeAnnotationReply`)
 * once per member, by rebuilding a single-item envelope string per annotation.
 *
 * qcfix/batch-claim (F3): a batch parse failure must NEVER hand the raw batch
 * content to `finalizeAnnotationReply` — that function's own single-item
 * parser (`parseRevanoteOutput`) happily accepts a lone
 * `{"resolved":true,...}` object (a shape a batch turn can legitimately emit
 * by mistake), so every member would silently inherit ONE verdict meant for
 * (at most) one annotation. Instead every member is finalized directly as
 * failed/resolved:false, carrying the batch parser's own failure reason, via
 * the same `envelopeForBatchItem` shape the success path already uses — never
 * by re-parsing `content` as a single result.
 */
async function finalizeBatchReply(token: string, content: string): Promise<void> {
  const batch = inFlightBatches.get(token)
  inFlightBatches.delete(token)
  if (!batch) return
  const { userId, sessionId, members } = batch

  const parsedRaw = parseRevanoteBatchOutput(content)
  // Defence in depth behind shouldFinalize (the terminal-timeout path finalizes
  // regardless): a reply echoing another turn's id is never applied to these
  // members -- it finalizes them as an honest failure.
  const foreign = parsedRaw.ok && parsedRaw.value.dispatch_id !== batch.dispatchId
  const parsed = foreign
    ? ({ ok: false, reason: 'dispatch_id_mismatch', detail: 'dispatch_id_mismatch' } as const)
    : parsedRaw
  if (!parsed.ok) {
    await Promise.all(
      members.map((m) =>
        finalizeAnnotationReply({
          sessionId,
          runId: m.runId,
          annotationId: m.annotationId,
          userId,
          startedAt: m.startedAt,
          content: envelopeForBatchItem(
            { resolved: false, action_taken: `batch_parse_failed:${parsed.reason}`, files_changed: [] },
            m.runId,
          ),
        }),
      ),
    )
    return
  }

  const byExternalId = new Map(parsed.value.annotations.map((a) => [a.annotation_id, a]))
  await Promise.all(
    members.map((m) => {
      const item = byExternalId.get(m.externalId)
      const envelope = envelopeForBatchItem(
        item ?? { resolved: false, action_taken: 'missing_from_reply', files_changed: [] },
        m.runId,
      )
      return finalizeAnnotationReply({
        sessionId,
        runId: m.runId,
        annotationId: m.annotationId,
        userId,
        startedAt: m.startedAt,
        content: envelope,
      })
    }),
  )
}

let sweepTimer: ReturnType<typeof setInterval> | null = null

/** Boot-started sweep (idempotent), mirrors the other reapers in this codebase. */
export function startBatchSweep(intervalMs: number = batchPollMs()): void {
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    void sweepBatchDispatch().catch((err: any) =>
      console.error(`[revanote.batch] sweep failed: ${err?.message ?? err}`),
    )
  }, intervalMs)
  sweepTimer.unref?.()
}

export function stopBatchSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer)
  sweepTimer = null
}

/** Test-only reset. */
export function _resetBatchDispatchState(): void {
  inFlightBatches.clear()
  redispatchFailures.clear()
}

/** Test-only: pre-register another dispatch's in-flight entry under `token`. */
export function _seedInFlightBatchForTest(
  token: string,
  entry: { userId: string; sessionId: string; claimedIds: string[] },
): void {
  inFlightBatches.set(token, {
    userId: entry.userId, sessionId: entry.sessionId, dispatchId: '', members: [], claimedIds: new Set(entry.claimedIds),
  })
}
