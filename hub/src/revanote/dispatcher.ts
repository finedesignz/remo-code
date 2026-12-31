/**
 * Revanote dispatcher (Round-2 migration — now an adapter over the shared
 * session-dispatch pipeline `hub/src/dispatch/`).
 *
 * Previously this module hand-rolled: threshold gate → per-source budget gate →
 * session resolution → offline grace park → per-session queue claim →
 * agent-socket send → run-lifecycle finalize hook. All of that machinery now
 * lives behind `dispatch()` in `hub/src/dispatch/pipeline.ts`. This file is the
 * thin revanote adapter: it resolves the annotation's mapping → session, builds
 * the prompt + a `RunStore` that persists/updates `annotation_runs` and the
 * `annotations` status enum, sets the gate list
 * (threshold → cost-cap → revanote-budget — IR-1/IR-2), provides the offline
 * `replay`/`onParkExpire` thunks, and maps the pipeline's `DispatchOutcome`
 * back to the WS events + annotation status vocabulary revanote already emits.
 *
 * Finalize is no longer wired here: the agent ws assistant_message branch calls
 * `dispatch.onSessionReply(sessionId, content)`, which fires `RunStore.onFinalize`
 * for the in-flight annotation run and promotes/re-dispatches any queued
 * annotationId through the full gate list again. `onFinalize` carries the exact
 * legacy `run-lifecycle.onAgentReply` behaviour: parse the `<<JSON>>…<<END>>`
 * envelope, mark the annotation resolved/failed, run the merge gate, and ENQUEUE
 * the outbound callback (always with `annotation_id`).
 *
 * The per-source revanote budget gate (`users.revanote_budget_pct`) is layered
 * ON TOP of the global daily cost cap as a third `DispatchGate` — it is NOT a
 * substitute for the cost cap (IR-1).
 *
 * Behaviour preserved verbatim:
 *   - threshold gate first, cost-cap second, revanote-budget third (IR-2);
 *     cost-cap non-bypassable (IR-1). NOTE: the legacy dispatcher had NO global
 *     daily-cost-cap gate — only the Claude usage threshold + the per-source
 *     budget. The migration ADDS `dailyCostCapGate` per the IR-1 mandate.
 *   - threshold / budget block → annotation 'failed' + skip_reason + reject
 *     callback (errorTag 'budget_threshold').
 *   - no session/mapping → annotation 'failed' + reject callback ('no_target').
 *   - offline target → grace park + annotation 'pending'(skip_reason
 *     'session_offline'); TTL lapse → 'failed_offline'(target_offline_expired)
 *     (now via onParkExpire). Revanote now opts into spawn-on-error via the
 *     `ensureOnline` dep (REMO_SPAWN_ON_ERROR): an offline-but-mapped target is
 *     lazy-STARTed through the supervisor before parking, mirroring error-capture.
 *   - queue dropped → annotation 'failed'(session_busy) + reject callback
 *     ('session_busy').
 *   - dispatched → insert annotation_run(in_flight), persist user message,
 *     broadcast it, send, annotation 'dispatched', broadcast revanote_dispatched.
 *
 * Fire-and-forget tail off the webhook handler. Never blocks intake.
 */
import { sql } from '../db/postgres.ts'
import {
  getAnnotationById,
  insertAnnotationRun,
  updateAnnotationRun,
  parkAnnotationOfflineIfPending,
  expireParkedAnnotation,
  recordDispatchIfDispatched,
  failAnnotationIfDispatched,
  resolveRevanoteMappingForHost,
  sumTodayAnnotationCostForUser,
  claimAnnotationsAtSend,
  failAnnotationIfPending,
  type AnnotationRow,
  type RevanoteMapping,
} from '../db/revanote-dal.ts'
import { findSessionByProjectDir, insertMessage } from '../db/dal.ts'
import { getGraceBuffer } from '../dispatch/grace.ts'
import { getChannel, broadcastRevanoteEvent, broadcastToSubscribers } from '../ws/registry.ts'
import { renderAnnotationPrompt, storagePrefix, previewComment } from './prompt.ts'
import { finalizeAnnotationReply } from './run-lifecycle.ts'
import { ENVELOPE_RE, extractDispatchId } from './result-schema.ts'
import {
  dispatch,
  type DispatchRequest,
  type DispatchGate,
  type PipelineDeps,
  type RunStore,
} from '../dispatch/pipeline.ts'
import { thresholdGate, dailyCostCapGate, dailyTokenCapGate, sessionInjectRateGate } from '../dispatch/gates.ts'
import { automationKillSwitchGate } from '../dispatch/automation-controls.ts'
import { sharedTreeGate } from '../sessions/shared-tree.ts'
import { ensureSessionOnline } from '../dispatch/spawn-on-error.ts'

export type DispatchOutcome =
  | { status: 'dispatched'; run_id: string; session_id: string }
  | { status: 'queued' }
  | { status: 'skipped'; skip_reason: string }
  | { status: 'failed'; skip_reason: string }
  | { status: 'noop'; skip_reason: string }

/**
 * Single-path NARRATION timeout (the pipeline's `finalizeTimeoutMs`): after this,
 * the next message finalizes unconditionally. NOT the run's liveness ceiling --
 * the hook itself lives until REMO_DISPATCH_HOOK_MAX_MS (`hookMaxMsFromEnv`),
 * which is what the retry endpoint uses.
 */
export function singleRunMaxMs(): number {
  return Number(process.env.REVANOTE_FINALIZE_TIMEOUT_MS ?? 20 * 60 * 1000)
}

export function hostOf(pageUrl: string): string {
  try {
    return new URL(pageUrl).host
  } catch {
    return ''
  }
}

/**
 * Best-effort timezone read. Falls back to UTC on lookup failure.
 */
export async function getUserTimezone(userId: string): Promise<string> {
  try {
    const rows = await sql<{ tz: string | null }[]>`
      SELECT COALESCE(timezone, 'UTC') AS tz FROM users WHERE id = ${userId} LIMIT 1
    `
    return rows[0]?.tz || 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * Per-source budget gate. Treats `users.revanote_budget_pct` (default 60) as a
 * percentage of the daily cap. When today's revanote-attributed cost already
 * meets-or-exceeds that fraction, refuse new dispatches with
 * `revanote_budget_exceeded:<detail>`. This is a `DispatchGate` so it runs in
 * the shared pipeline gate chain AFTER threshold + cost-cap — layered ON TOP of
 * the global cost cap (IR-1), never a substitute.
 *
 * Exported so the budget-gate unit test can exercise it directly.
 */
export function revanoteBudgetGate(userId: string, timezone: string): DispatchGate {
  return {
    name: 'revanote_budget',
    async check(_req: DispatchRequest) {
      const rows = await sql<{ cap: string; pct: number | null }[]>`
        SELECT daily_cost_cap_usd::text AS cap, revanote_budget_pct AS pct
          FROM users WHERE id = ${userId} LIMIT 1
      `
      const cap = Number(rows[0]?.cap ?? 10)
      // No cap configured → no per-source budget either (fail-open, matches legacy).
      if (!Number.isFinite(cap) || cap <= 0) return { ok: true }
      const pct = rows[0]?.pct ?? 60
      const sourceCap = cap * (pct / 100)
      const spent = await sumTodayAnnotationCostForUser(userId, timezone)
      if (spent >= sourceCap) {
        return {
          ok: false,
          reason: `revanote_budget_exceeded:spent=${spent.toFixed(4)}>=cap=${sourceCap.toFixed(4)}`,
        }
      }
      return { ok: true }
    },
  }
}

async function resolveSessionId(
  userId: string,
  mapping: RevanoteMapping | null,
): Promise<string | null> {
  if (!mapping) return null
  const sess = await findSessionByProjectDir(userId, mapping.repo_path)
  return sess?.id ?? null
}

export interface ResolvedTarget {
  mapping: RevanoteMapping | null
  sessionId: string | null
}

/**
 * Resolve an annotation's mapping + target session (host lookup, then a
 * still-online bound session_id, else a fresh mapping->session lookup).
 * Extracted so the batch coalescer (`batch-dispatch.ts`) can group pending
 * annotations by the SAME target session a solo dispatch would land on,
 * without duplicating this logic.
 */
export async function resolveMappingAndSession(
  userId: string,
  ann: AnnotationRow,
): Promise<ResolvedTarget> {
  const host = hostOf(ann.page_url)
  const mapping = await resolveRevanoteMappingForHost(userId, host)
  const boundSessionOnline = !!ann.session_id && getChannel(ann.session_id) != null
  const sessionId = boundSessionOnline ? ann.session_id : await resolveSessionId(userId, mapping)
  return { mapping, sessionId: sessionId ?? null }
}

/**
 * Helper: queue an immediate callback for a pre-dispatch rejection. Loaded
 * lazily so test environments without the callback module loaded don't crash.
 * ALWAYS carries the external `annotation_id` (revanote invariant). Exported
 * so the batch coalescer can reuse the exact same reject-callback shape for a
 * whole-batch gate block / offline-expiry.
 */
export async function enqueueRejectionCallback(
  ann: AnnotationRow,
  errorTag: string,
  detail: string,
): Promise<void> {
  try {
    const { scheduleImmediateCallback } = await import('./callback.ts')
    await scheduleImmediateCallback(ann, {
      annotation_id: ann.annotation_id_external,
      resolved: false,
      action_taken: errorTag,
      agent_reply: null,
      files_changed: [],
      deployed: false,
      error: detail,
    })
  } catch (err: any) {
    console.warn(`[revanote.dispatcher] enqueueRejectionCallback failed: ${err?.message ?? err}`)
  }
}

export interface DispatchOpts {
  /**
   * Bypass batch coalescing and dispatch this ONE annotation immediately, even
   * when it carries a `batch_id`. Used by the manual retry endpoint
   * (`POST /api/revanote/annotations/:id/retry`) — a human explicitly retrying
   * one comment should not sit behind the batch debounce window.
   */
  forceSingle?: boolean
}

export async function dispatchPendingAnnotation(
  annotationId: string,
  opts: DispatchOpts = {},
): Promise<DispatchOutcome> {
  const ann = await getAnnotationById(annotationId, await peekUserIdForAnnotation(annotationId))
  if (!ann) return { status: 'noop', skip_reason: 'annotation_not_found' }
  if (ann.status !== 'pending' && ann.status !== 'failed_offline') {
    return { status: 'noop', skip_reason: `not_pending:${ann.status}` }
  }
  return await dispatchAnnotationRow(ann, opts)
}

async function peekUserIdForAnnotation(annotationId: string): Promise<string> {
  const rows = await sql<{ user_id: string }[]>`SELECT user_id FROM annotations WHERE id = ${annotationId}`
  return rows[0]?.user_id ?? ''
}

/**
 * Dispatch entrypoint used by the webhook (already has the annotation row).
 * Returns the outcome but never throws — failures are recorded on the row.
 */
export async function dispatchAnnotationRow(
  ann: AnnotationRow,
  opts: DispatchOpts = {},
): Promise<DispatchOutcome> {
  if (ann.status === 'archived') return { status: 'noop', skip_reason: 'annotation_archived' }
  const userId = ann.user_id
  const tz = await getUserTimezone(userId)

  // Resolve mapping (host → repo_path + deploy strategy) + session up front so
  // the pipeline has a concrete target. A missing session is NOT a pipeline gate
  // (it is a target-resolution failure with its own reject-callback semantics),
  // so we short-circuit it here before entering dispatch().
  //
  // A previously-bound session_id is only trustworthy while that session is
  // actually online. Once a supervisor session dies and is replaced (new
  // session_id, same project_dir -- see dal.ts session-connect-time supersede),
  // the old id is permanently dead: getChannel() never finds it again, so a
  // naive `ann.session_id || resolveSessionId(...)` would park/expire this
  // annotation forever instead of ever re-resolving to the replacement. Only
  // reuse the bound id when it's actually live; otherwise fall through to a
  // fresh mapping->session lookup so the row self-heals onto whatever session
  // is actually serving this project_dir today. Healthy (online) rows are
  // unaffected -- this never re-resolves a session that's already reachable.
  const { mapping, sessionId } = await resolveMappingAndSession(userId, ann)
  if (!sessionId) {
    const reason = mapping ? 'session_not_found_for_repo' : 'no_mapping_for_host'
    // CAS on 'pending': a duplicate webhook can hand us an already-resolved row
    // whose mapping has since disappeared — never overwrite it or send a callback.
    if (!(await failAnnotationIfPending(ann.id, reason, null))) {
      return { status: 'noop', skip_reason: 'not_pending' }
    }
    broadcastRevanoteEvent(userId, {
      type: 'revanote_skipped', annotation_id: ann.id, skip_reason: reason,
    })
    void enqueueRejectionCallback(ann, 'no_target', reason)
    return { status: 'failed', skip_reason: reason }
  }

  // DECISION LOCKED (feat/revanote-batch-dispatch): coalescing is keyed ONLY on
  // `batch_id` (only 3/88 sampled prod annotations carried it, but where present
  // it correctly grouped a burst — no other grouping key is invented here). A
  // batch-carrying annotation is NOT dispatched here: it stays 'pending' and the
  // batch sweep (`batch-dispatch.ts`) gathers every pending annotation sharing
  // this batch_id + user + resolved session once no new arrival lands within
  // `REMO_REVANOTE_BATCH_DEBOUNCE_MS`, then dispatches them as ONE token. The
  // manual retry endpoint passes `forceSingle` to bypass this and dispatch the
  // one annotation immediately regardless of batch_id.
  const batchId =
    typeof (ann.payload_raw as any)?.batch_id === 'string' && (ann.payload_raw as any).batch_id !== ''
      ? (ann.payload_raw as any).batch_id
      : null
  if (batchId && !opts.forceSingle) {
    return { status: 'queued' }
  }

  // Prompt + stored chat content. Built once; the RunStore's send persists the
  // user message, broadcasts it, and forwards it on the agent socket. The
  // ATOMIC CLAIM (qcfix/r2-claim-at-send, closes R2-1/R2-2) no longer happens
  // here — a claim taken before dispatch() admitted this row past the queue
  // stranded every merely-QUEUED annotation at a claimed-but-never-sent state
  // across a hub restart. It now happens inside `deps.send` below, immediately
  // before the WS push, so a queued row stays 'pending' exactly as
  // restart-recoverable as before any claim existed.
  //
  // The prompt must state this dispatch's GENERATION id (the annotation_runs id
  // open() creates) so the reply can echo it; it is therefore rendered in
  // `deps.send` once `openedRunId` exists, not here.
  let openedRunId = ''

  const store: RunStore = {
    // Insert the annotation_run row (in_flight) and RETURN its id — the pipeline
    // threads this id into the finalize hook, so onFinalize / markFailed receive
    // the real run id as their token arg. Fires exactly when the pipeline
    // actually dispatches (after gates + queue claim + online check), never for
    // a skipped / dropped / queued / parked annotation — matching the legacy
    // "insert the run row when we send" rule. A lost send-time claim race
    // (markFailed's 'already_claimed' branch below) cancels this row rather
    // than leaving it a dangling 'in_flight' orphan.
    async open(_req) {
      const run = await insertAnnotationRun({
        annotation_id: ann.id, user_id: userId, session_id: sessionId,
      })
      openedRunId = run.id
      return run.id
    },
    // Gate / queue rejections. The pipeline passes the gate reason or
    // 'session_busy'. We translate to the revanote skip vocabulary + reject
    // callback (always carries annotation_id).
    async markSkipped(_token, reason) {
      // session_busy comes from the queue drop; everything else is a gate block
      // (quota_threshold_reached / daily_cost_cap / revanote_budget_exceeded).
      // A shared-tree refusal is another session using the repo, not a budget.
      const isBusy = reason === 'session_busy' || reason.startsWith('shared_tree')
      // CAS on 'pending' (same as the batch path): a row a concurrent dispatch
      // already claimed/resolved keeps its state and gets no rejection callback.
      if (!(await failAnnotationIfPending(ann.id, reason, sessionId))) return
      broadcastRevanoteEvent(userId, {
        type: 'revanote_skipped', annotation_id: ann.id, skip_reason: reason,
      })
      void enqueueRejectionCallback(ann, isBusy ? 'session_busy' : 'budget_threshold', reason)
    },
    // `runId` is the id returned by open(), threaded back by the pipeline. This
    // is the exact legacy `run-lifecycle.onAgentReply` body: envelope parse →
    // annotation status → merge gate → outbound callback enqueue.
    async onFinalize(runId, replyContent) {
      await finalizeAnnotationReply({
        sessionId,
        runId,
        annotationId: ann.id,
        userId,
        startedAt: openStartedAt,
        content: replyContent,
      })
    },
    async markStopped(runId, reason) {
      const failedNow = await failAnnotationIfDispatched(ann.id, reason)
      await updateAnnotationRun(runId, { status: 'cancelled', error: reason, finished_at: new Date() })
      if (failedNow) await enqueueRejectionCallback(ann, reason, 'The owner stopped this run before it finished.')
    },
    async markFailed(runId, errMsg) {
      if (errMsg === 'session_offline') {
        // Offline detected BEFORE the claim: the row is still 'pending' and the
        // stale-pending sweep re-dispatches it. Only close the spurious run.
        await updateAnnotationRun(runId, {
          status: 'cancelled', error: 'session_offline', finished_at: new Date(),
        })
        return
      }
      if (errMsg === 'already_claimed') {
        // Lost the send-time claim race (qcfix/r2-claim-at-send): another
        // caller (a forceSingle retry, or an overlapping batch sweep tick)
        // claimed this annotation between open() and send(). That caller
        // owns its fate now — never mark it 'failed' out from under them.
        // Only close out the spurious annotation_run row open() created.
        await updateAnnotationRun(runId, {
          status: 'cancelled', error: 'lost_claim_race', finished_at: new Date(),
        })
        return
      }
      // CAS on the row this call claimed ('dispatched'); a finalized row keeps its state.
      const failedNow = await failAnnotationIfDispatched(ann.id, `agent_send_failed: ${errMsg}`)
      await updateAnnotationRun(runId, {
        status: 'failed', error: `agent_send: ${errMsg}`, finished_at: new Date(),
      })
      // Tell revanote, like every other rejection path. Without it a comment
      // whose send failed — or whose session died mid-run and was released by
      // the dead-session reaper — stayed in_progress in revanote forever and
      // was never re-sent.
      if (failedNow) await enqueueRejectionCallback(ann, 'agent_send_failed', errMsg)
    },
    // Coding-agent turns narrate progress ("Implementer running. Waiting for
    // build + PR result.") before the turn that actually carries the
    // `<<JSON>>...<<END>>` envelope. Only an envelope-bearing message (or the
    // bounded `finalizeTimeoutMs` terminal fallback in the pipeline) should
    // consume the finalize hook — otherwise narration gets misparsed as
    // `envelope_missing` and a real reply is silently eaten. `parseRevanoteOutput`'s
    // fence/bare-prose fallbacks are intentionally NOT treated as "final" here:
    // they exist so a message that DOES finalize (envelope found, or the
    // timeout forces it) still produces a usable result, not so a random
    // narration line prematurely ends the wait.
    //
    // Generation binding: the envelope must ALSO echo THIS dispatch's id. A reply
    // is correlated by session only, so a late reply from a previous dispatch on
    // the same session (hub restart + redispatch, retry) would otherwise finalize
    // this one. A missing or different id means "not mine": the hook stays armed
    // and the reply is dropped here, never applied.
    shouldFinalize(content) {
      if (!ENVELOPE_RE.test(content)) return false
      const echoed = extractDispatchId(content)
      if (echoed === openedRunId) return true
      console.warn(
        `[revanote.dispatcher] reply dropped: dispatch_id ${echoed ? `"${echoed}"` : '(missing)'} ` +
          `is not run=${openedRunId} annotation=${ann.id} session=${sessionId}`,
      )
      return false
    },
  }

  // Captured when open() fires so onFinalize can compute duration_ms with legacy
  // parity (it measured from run insert → reply).
  let openStartedAt = Date.now()
  const origOpen = store.open!
  store.open = async (req) => {
    openStartedAt = Date.now()
    return origOpen(req)
  }

  const deps: PipelineDeps = {
    // IR-1: cost-cap non-bypassable. IR-2: threshold → cost-cap → revanote-budget.
    // sessionInjectRateGate: an annotation flood must not drive N turns/hour into the
    // bound session — a rate ceiling, not just a $ / token one.
    gates: [automationKillSwitchGate, sharedTreeGate, thresholdGate, dailyCostCapGate, dailyTokenCapGate, sessionInjectRateGate, revanoteBudgetGate(userId, tz)],
    store,
    // Bounded terminal fallback for `store.shouldFinalize` above: a session
    // that never emits the envelope still resolves (as an honest parse
    // failure via `parseRevanoteOutput`'s bare-prose tolerance) instead of
    // leaving the hook — and the annotation — hanging forever.
    finalizeTimeoutMs: singleRunMaxMs(),
    isOnline: (req) => getChannel(req.sessionId) != null,
    // Spawn-on-error (opt-in via REMO_SPAWN_ON_ERROR): when the bound session is
    // offline, lazy-START it via the supervisor before parking, so an offline-but-
    // mapped target auto-wakes on an inbound annotation. Runs only after the gate
    // list passes (cost-cap etc. stay non-bypassable); leak-safe + dormant by default.
    // Wake with the session's OWN permission posture (bounded by the supervisor's
    // allow_dangerous_skip_permissions ceiling) so the revived headless runner can
    // actually apply fixes, not just reply — a stream-json runner started without
    // skip-permissions stalls on the first prompt and edits nothing.
    ensureOnline: (req) =>
      ensureSessionOnline(req.userId, req.sessionId, { useSessionSkipPermissions: true }),
    // Offline replay: re-run the full dispatch for this pending annotation.
    replay: async () => {
      await dispatchPendingAnnotation(ann.id)
    },
    // Grace TTL lapse → legacy expire-mark (failed_offline/target_offline_expired).
    onParkExpire: async () => {
      // CAS on the parked state: a row since claimed/dispatched/resolved (session
      // came back, retry via a replacement session) keeps its state and gets no
      // false target_offline callback.
      if (!(await expireParkedAnnotation(ann.id))) return
      // Tell revanote the dispatch failed so its annotation reverts
      // in_progress → todo (via how-callback resolved:false), matching the other
      // rejection paths (no_target / session_busy / budget). Without this an
      // offline-expired comment hangs in_progress in the revanote UI forever with
      // no reply and can never be re-dispatched.
      await enqueueRejectionCallback(ann, 'target_offline', 'target_offline_expired')
    },
    // Ship the user_message: SEND-TIME CLAIM (qcfix/r2-claim-at-send, R2-1),
    // then persist chat history, broadcast to subscribers, then forward on
    // the socket. Runs for BOTH a first dispatch and a promoted queue
    // re-dispatch — dispatch() calls this same fn either way — so a merely
    // queued annotation never reaches this claim at all and stays 'pending'.
    send: async (req) => {
      // Channel BEFORE the claim (same ordering as the batch path): a null
      // lookup after the claim would strand the row 'dispatched'.
      const channel = getChannel(req.sessionId)
      if (!channel) throw new Error('session_offline')
      // Generation binding: the claim records this dispatch's run id as the row's
      // current_run_id, and the prompt tells the agent to echo it.
      const [claimedId] = await claimAnnotationsAtSend([ann.id], { [ann.id]: openedRunId })
      if (!claimedId) throw new Error('already_claimed')
      const promptBody = renderAnnotationPrompt({ annotation: ann, mapping, dispatchId: openedRunId })
      const storedContent = `${storagePrefix(ann.comment)}\n\n${promptBody}`
      req.prompt = promptBody
      const msg = await insertMessage(req.sessionId, 'user', storedContent)
      broadcastToSubscribers(req.sessionId, {
        type: 'message', session_id: req.sessionId, message: msg,
      })
      channel.ws.send(
        JSON.stringify({ type: 'user_message', id: msg.id, content: req.prompt, ts: msg.created_at }),
      )
    },
  }

  const req: DispatchRequest = { userId, sessionId, token: ann.id, prompt: '' }
  const outcome = await dispatch(req, deps)

  // CAS on 'pending': a row a retry/replay claimed in between is not reverted.
  const markParkedOffline = async (): Promise<DispatchOutcome> => {
    if (await parkAnnotationOfflineIfPending(ann.id, sessionId, mapping?.id ?? null)) {
      broadcastRevanoteEvent(userId, {
        type: 'revanote_skipped', annotation_id: ann.id, skip_reason: 'session_offline',
      })
    }
    return { status: 'skipped', skip_reason: 'session_offline' }
  }

  switch (outcome.kind) {
    case 'dispatched':
      // Legacy parity: status='dispatched' + broadcast AFTER the send succeeds.
      // outcome.runId is the id open() returned (the real annotation_run id).
      // CAS on 'dispatched': a reply that already finalized the row is not regressed.
      if (await recordDispatchIfDispatched(ann.id, {
        session_id: sessionId, mapping_id: mapping?.id ?? null, dispatched_at: new Date(),
      })) {
        broadcastRevanoteEvent(userId, {
          type: 'revanote_dispatched',
          annotation_id: ann.id,
          run_id: outcome.runId,
          session_id: sessionId,
          dispatched_at: new Date().toISOString(),
        })
      }
      return { status: 'dispatched', run_id: outcome.runId, session_id: sessionId }
    case 'queued':
      // qcfix/r2-claim-at-send: the send-time claim lives in `deps.send`, which
      // a merely-queued request never reaches — this row genuinely stays
      // 'pending' (not claimed) until promotion re-dispatches it via
      // onSessionReply, which re-enters dispatch() -> send() and claims then.
      return { status: 'queued' }
    case 'parked_offline':
      // Legacy parity: an offline target was marked 'pending'(session_offline)
      // and parked in grace. The pipeline parks for us (TTL lapse fires
      // onParkExpire → failed_offline); we own the immediate skip-mark +
      // broadcast here so the row reflects the offline state.
      return await markParkedOffline()
    case 'dropped_busy':
      // markSkipped(session_busy) already fired inside the pipeline.
      return { status: 'skipped', skip_reason: 'session_busy' }
    case 'skipped':
      // markSkipped(reason) already fired inside the pipeline (gate block).
      return { status: 'skipped', skip_reason: outcome.reason }
    case 'failed':
      // Send-time `session_offline` (channel vanished between the pipeline's
      // isOnline and send()): park exactly like `parked_offline` -- single grace
      // entry + CAS park -- instead of leaving a bare 'pending' row that the
      // stale sweep would re-send forever.
      if (outcome.reason === 'session_offline') {
        getGraceBuffer().register(sessionId, () => deps.replay(req), {
          dedupeKey: req.token,
          onExpire: () => deps.onParkExpire!(req),
        })
        return await markParkedOffline()
      }
      // markFailed already fired inside the pipeline.
      return { status: 'failed', skip_reason: 'agent_send_failed' }
  }
}

// Re-export for the comment_preview render path used by the webhook handler.
export { previewComment }
