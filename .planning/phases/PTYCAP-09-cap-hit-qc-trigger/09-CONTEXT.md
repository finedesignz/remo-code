# Phase PTYCAP-09 - Cap-Hit -> QC Trigger - CONTEXT (locked decisions)

Date: 2026-10-13. Branch: phase-ptycap-09-cap-hit-qc-trigger (based on Phase 8). Source: 09-SPEC.md + ROADMAP Phase 9 + code read of
hub/src/dispatch/{gates,pipeline,automation-controls}.ts, hub/src/task-qc/*, hub/src/scheduler/senders/task-qc.ts (READ ONLY), hub/src/db/schema.sql.
Auto-defaults were chosen where the spec offered a choice; each is marked [AUTO]. Contradictions between spec and code are marked [CONTRADICTION].

## Goal (unchanged)
A cap block becomes ONE typed `CapHitEvent` with an attributed cause; when allowed it triggers at most ONE bounded, non-recursive, deterministic
Phase-8 pass scoped to the cause, else one throttled escalation email. Flag OFF = byte-identical to today. 80% brakes, 20% engine.

## Real names found in code (replace spec/assumed names)
| Spec / assumed | Real |
|---|---|
| Phase 4 "lifetime counter" | `reserveInject` / `releaseInject` / `lifetimeCounterCheck` in `hub/src/dispatch/automation-controls.ts`; reason `lifetime_inject_exhausted:<n>>=<cap>`; env `REMO_AUTOMATION_LIFETIME_INJECT_CAP` (default 1000) |
| Phase 4 "kill switch" | `isAutomationHalted`, `haltBeforeMachineSend({userId})`, reason `automation_halted:<scope>`; env break-glass `REMO_AUTOMATION_KILL_SWITCH` |
| "taskqc counter key" | `taskqc:<userId>`, assigned ONLY in `scheduler/senders/task-qc.ts`, actor `'task-qc'` |
| `enqueueQcRun` | does NOT exist. Phase 8 exports `runTaskQcPass({userId, scope?:{taskIds?,detectors?}, origin, deps})` (engine.ts), `claimTaskQcRun` (run-claim.ts), `deliverDigest` (digest.ts), `isTaskQcEnabled`/`isTaskQcAutofixEnabled`/`clampBounds` (flags.ts), `SAFE_FIXES` + `applyFix` throwing `UnlistedFixKindError` (safe-fixes.ts) |
| `TaskQcOrigin` | `'schedule' \| 'run_now'` only (types.ts, Phase 8, not edited). Phase 9 passes `'run_now'`; cap provenance lives in `cap_hit_events`, not in the engine |
| Gate reasons | `over_daily_cost_cap:`, `over_daily_token_cap:`, `over_session_inject_rate:`, `lifetime_inject_exhausted:`, `programmatic_credit_halt:` (dailyCostCapGate returns the programmatic halt too) |
| E4A send | `lib/email.ts sendEmail()` (field `from_inbox_id`, env `E4A_INBOX_ID`); returns false on failure, never throws |
| Dispatch source | NONE on `DispatchRequest` today (fields: userId, sessionId, token, prompt, humanInteractive?, counterKey?) |

## Decisions

D-01 [AUTO] Module location: `hub/src/cap-qc/` with files `flags.ts` (leaf, no imports), `types.ts`, `origin.ts`, `attribute.ts`, `emit.ts`, `handle.ts`, `budget.ts`, `run.ts`, `escalate.ts`, `dal.ts`.
`cap-qc/` imports NOTHING from `dispatch/pipeline` except `import type`, never `launchSessionForUser`, `dispatch(`, `enqueueQcRun`, `senders/agent`, `orchestrator/inject`, `task-macros`,
and contains no literal `reserveInject(` nor `counterKey:` assignment (both are repo-wide allowlisted by `reserve-caller-guard.test.ts` / `counter-key-assignment-guard.test.ts`; we do NOT widen those allowlists).

D-02 [AUTO] Emission seam = observer at the pipeline's skipped mapping, NOT an edit to gates.ts. `gates.ts` return semantics stay byte-identical. In `dispatch()` the two cap-bearing skip exits are
(a) the `runGates` block (`blocked` string) and (b) the `preSendGuard` refusal (`lifetime_inject_exhausted`, `over_session_inject_rate` from the atomic reservation; `automation_guard_error` and kill-switch reasons are NOT caps). The final-halt exit is a kill switch, not a cap: no event.
Each of these exits gets ONE added statement `observeCapSkip(req, reason)` placed after the existing `markSkipped` and before `return { kind: 'skipped' }`.
`observeCapSkip` lives in `cap-qc/flags.ts`-gated glue inside pipeline.ts: `if (!isCapQcEnabled()) return` (sync env read, leaf import) else `void import('../cap-qc/emit.ts').then(m => m.emitCapHit(req, reason)).catch(() => {})`.
Flag OFF: no dynamic import, no handler loaded, return values and timing unchanged => byte-identical outcome. Emit is fire-and-forget, so a failing/slow handler can never un-block a gate (CQ-01 non-blocking).
Reason -> cap map (prefix match, one place, `cap-qc/types.ts capFromReason`): `over_daily_token_cap`->daily_token, `over_daily_cost_cap`->daily_cost, `over_session_inject_rate`->session_inject_rate, `lifetime_inject_exhausted`->lifetime_inject, `programmatic_credit_halt`->programmatic_halt; anything else -> no event.
A promoted waiter re-enters `dispatch()` and is a legitimate separate cap-hit.

D-03 [AUTO] Server-inferred origin: add optional `origin?: DispatchOrigin` to `DispatchRequest`, assigned ONLY by allowlisted server modules (new static guard `cap-qc-origin-guard.test.ts`, same shape as the counterKey guard; the ws/client ingress and every route that parses client payloads must never assign it, and client-asserted `origin` is dropped by the existing field-picking of those ingresses; a negative test proves it).
Tagging sites (one property each): `orchestrator/inject.ts` (2 req literals) 'orchestrator'; `scheduler/senders/agent.ts` and `scheduler/senders/triage.ts` 'scheduler'; `error-capture/dispatcher.ts` 'error_capture'; `feedback/dispatcher.ts` 'feedback'.
`origin.ts inferOrigin(req)`: explicit `req.origin` wins; else `req.humanInteractive` => 'human'; else `counterKey` prefix `taskqc:` => 'task_qc'; else 'unknown'.
Untagged callers (revanote, telegram, ask, work) resolve to 'unknown' and are NOTIFY-ONLY, same as 'human' (fail-safe: an untagged source can never spawn QC). [CONTRADICTION-minor] spec origin enum has 6 values; we add 'unknown' as a 7th, notify-only. Documented.
How 'task_qc' is derivable: Phase 8 never calls `dispatch()` (FORK-1), so no pipeline gate can fire inside a QC run. QC-origin cap-hits come from (1) any req whose counterKey starts with `taskqc:` or origin 'task_qc' (defence in depth), and (2) the Phase-9 runner's OWN refusals (`run.ts` emits `origin:'task_qc'` when its lifetime-slot reservation or its kill-switch/budget check refuses). Phase 8's sender refusals stay as Phase 8 ships them (finalizeRun skipped); not rewired (task-qc.ts is read only).

D-04 [AUTO] AR-2 dedupe primitive = a dedicated claims table `cap_qc_claims` (plain composite PRIMARY KEY), NOT the spec's partial unique index on `cap_hit_events`.
Why: (1) the partial index's predicate is `disposition='qc_enqueued'`; any later UPDATE of the row's disposition (e.g. to completed/unfixable) silently RELEASES the claim, re-opening the window; (2) the index key needs `COALESCE(task_id,'')`, an expression index whose `ON CONFLICT` inference must restate the expression and predicate verbatim and is a PGlite-vs-postgres divergence risk; (3) `cap_hit_events` as both ledger and lock mixes an append-only audit trail with mutable state; (4) a PK on `(user_id, cap, task_key, window_bucket)` with `task_key TEXT NOT NULL DEFAULT ''` is plain idempotent DDL (`CREATE TABLE IF NOT EXISTS`), needs no predicate, works identically on PGlite and postgres:16.
Claim = `INSERT ... ON CONFLICT DO NOTHING RETURNING` inside the per-user advisory-locked budget transaction (D-05). Losers write NOTHING to the DB (log + in-process counter only) so a cap-hit storm cannot grow tables. `window_bucket = floor(epoch_ms / REMO_CAP_QC_DEDUPE_WINDOW_MS)` (text).
`cap_hit_events` stays the audit ledger (spec section 5 columns, no unique index, no CHECK on disposition so the vocabulary can grow under idempotent DDL).

D-05 [AUTO] AR-3 budget = per-user advisory lock `hashtext('capqc:'||user_id)` in one tx: (1) dedupe lookup -> `deduped`; (2) rolling-24h count of `cap_qc_claims` rows for the user >= `REMO_CAP_QC_DAILY_RUNS` (fail-CLOSED: non-positive/non-finite/unset-garbage => 0 => always refuse; unset => 3) -> `over_cap_qc_daily_runs`; (3) insert claim. 100 concurrent identical hits serialize on the lock: exactly one claim.
The lifetime counter (spec: "Phase 4 lifetime counter under key taskqc") is reached via a NEW thin wrapper inside `dispatch/automation-controls.ts`: `reserveTaskQcSlot(userId, token)` / `releaseTaskQcSlot(userId, token)` that call `reserveInject`/`releaseInject` with key `taskqc:<userId>`, actor 'task-qc'. Rationale: Phase 8 keeps `taskqc:` in its sender and the guards forbid assigning it elsewhere, but the controls module is already allowlisted for both `reserveInject(` and `counterKey`. The two guard tests are re-run unchanged; the Phase-9 diff to them is zero.

D-06 [AUTO] The QC run = Phase 8 machinery re-targeted, not a new engine and not an edit to task-qc.ts. `cap-qc/run.ts` does: `claimTaskQcRun` (Phase 8, gives a real `scheduled_task_runs` row = `qc_run_id`, and the single-open-run overlap guard against the scheduled pass) -> `reserveTaskQcSlot` -> `runTaskQcPass({userId, scope:{taskIds}, origin:'run_now', deps:{deadline, haltCheck}})` -> `deliverDigest` -> `finalizeRun`. It mirrors the sender's ordering and its `finalizeRun(... only_if_active)` contract. Auto-fix uses Phase 8's own `REMO_TASK_QC_AUTOFIX` (Phase 9 adds no fix kinds; allowlist = SAFE_FIXES = normalize_timezone, backfill_payload_from_sibling, rebind_dead_session). No code path re-enables, re-injects or retries the capped work.
No seeded `task_qc` row for the user => disposition `escalated_unfixable` reason `no_qc_task` (we never create scheduled tasks).

D-07 [AUTO] Attribution (CQ-01, [CONTRADICTION] spec says "from token_usage" but `token_usage` has NO task_id column, only `session_id`): attribute by (a) exact: `counterKey` `task:<id>` => that task, share null; (b) token_usage: sum all FOUR buckets (input+output+cache_creation+cache_read, matching `getTodayTokenTotal`) per session over the trailing window (window = 24h, independent of the dedupe knob), join `scheduled_tasks.session_id`, exclude task_type in ('task_qc','orchestrator') and names starting `__internal_`, and when one session is bound to more than one enabled task the session's tokens are AMBIGUOUS and that session is skipped (never guess). `top_spender_task_id` = largest; `share_pct` = its tokens / the user's total tokens in the window. Candidate scope for the pass = top 3 distinct attributable tasks (spec: "top-N spenders"; N=3, constant).
Unattributable (no candidates): event still recorded with `top_spender_task_id=null`; disposition `escalated_unfixable` reason `unattributed` (running a user-wide audit would WIDEN scope beyond a cause; scope may only narrow, F1-A4). Spec text "QC run still allowed (cause: unattributed)" is honored as: not an error, not dropped, escalated with `cause: unattributed`.

D-08 [AUTO][CONTRADICTION] CQ-04 "daily token cap ALREADY exceeded => zero QC runs" vs CQ-01/05 (a `daily_token` cap-hit means the cap is exceeded by definition). Resolution (conservative, matches the phase ethos "spawn ceilings fail closed"): `budget.ts spendCapExceeded(userId)` is true when the token cap OR the cost cap is currently over (`getTokenCapStatus`/`getCostCapStatus`, same functions the gates use). If true => `escalated_spend_cap_exceeded`, zero QC runs. Consequence stated plainly: `daily_token` and (usually) `daily_cost` cap-hits ALWAYS escalate and never run QC; QC runs for `session_inject_rate`, `lifetime_inject`, and `programmatic_halt` while spend caps are still under. This is the safe reading; because the Phase-8 engine spends zero tokens the guard is conservative, and relaxing it is a one-line change in `budget.ts` that needs owner sign-off. Flag this in the PR body.

D-09 [AUTO] Eligibility order inside `handleCapHit` (first match wins; every branch except the last ends in an escalation, never a spawn):
1. AR-1: `origin==='task_qc'` => `escalated_qc_origin` (BEFORE flags, dedupe, budget, DB reads other than the escalation throttle). Not conditional on any flag.
2. origin 'human' | 'unknown' => `escalated_not_eligible` (notify-only, spec section 8).
3. `isTaskQcEnabled()` false => `escalated_unfixable` reason `engine_off` (CQ-07: trigger cannot outrun its engine; escalates, never spawns).
4. kill switch (`haltBeforeMachineSend({userId})`) => `escalated_kill_switch`, zero runs.
5. `spendCapExceeded` (D-08) => `escalated_spend_cap_exceeded`.
6. attribution empty => `escalated_unfixable` reason `unattributed`.
7. claim/budget tx (D-05): deduped (silent) | `escalated_no_budget` (`over_cap_qc_daily_runs`) | claimed.
8. run (D-06): applied fixes => `qc_enqueued` stays (completed run recorded via `qc_run_id`; digest email is the "emails what it did" message); nothing applied => proposal digest + escalation `escalated_unfixable`.
The ledger row is written at the decision (once per non-deduped, non-throttled outcome). Disposition is final once written except `qc_run_id` back-fill; the claim lives in `cap_qc_claims`, so ledger updates can never release a claim.

D-10 [AUTO] Escalation (CQ-06) `escalate.ts`: sent via `lib/email.ts sendEmail` to `users.email`. ASCII-only text (rule 7b), fixed templates, `safeText` for any DB-derived value, never raw error messages. Body names: cap, the number (the gate reason string), attributed cause (task id + share, or "unattributed"), what QC tried (reason code in plain words), and the exact remediation for that cap (fixed per-cap template, e.g. the env var to review, the task-disable command from Phase 8's digest template).
Throttle: one email per `(user_id, cap)` per `REMO_CAP_QC_ESCALATION_THROTTLE_MS` via atomic upsert on `cap_qc_escalations(user_id, cap, last_sent_at)` (`INSERT ... ON CONFLICT (user_id,cap) DO UPDATE SET last_sent_at = now() WHERE cap_qc_escalations.last_sent_at < now() - interval RETURNING`). One row per (user,cap), no growth. If `sendEmail` returns false the throttle slot is released best-effort so the next hit retries. Throttled hits write nothing but a log line.
In-process storm guard (not a correctness mechanism): a bounded Map (max 1000 entries) keyed `(user,cap,origin,task|session)` with 30s TTL short-circuits repeat handling BEFORE any DB read. The DB claim/throttle remain the authority and survive restart.

D-11 [AUTO] Env knobs (all read at call time from `cap-qc/flags.ts`, leaf): `REMO_CAP_QC_ENABLED` (truthy 1|true|yes|on, default OFF); `REMO_CAP_QC_DAILY_RUNS` (default 3; unset => 3; set but non-positive/non-finite/non-integer => 0, fail CLOSED); `REMO_CAP_QC_DEDUPE_WINDOW_MS` (default 86400000; invalid => default, never "no dedupe"); `REMO_CAP_QC_ESCALATION_THROTTLE_MS` (default 3600000; non-positive/invalid => default). `REMO_TASK_QC_ENABLED` inherited (engine). No boot assertion is added for DAILY_RUNS (a bad value fails closed to 0 and escalates; it must never brick boot, unlike the spend caps).

D-12 [AUTO] DDL (all additive, idempotent, no UPDATE/DELETE in schema.sql, appended at the END of schema.sql after the Phase-8 block): `cap_hit_events` (spec section 5 minus the partial unique index; keeps `idx_cap_hit_user`), `cap_qc_claims`, `cap_qc_escalations`. Table-existence is tolerated: every cap-qc DB call is wrapped; a DB error in the handler is logged and the cap-hit simply behaves as today (the gate already blocked). The Phase-4 `assertAutomationControlsTables` pattern is NOT extended (flag-gated, optional tables; tests assert presence).

D-13 [AUTO] Tests: DB-free unit tests use the repo's existing fake-sql / mock.module patterns (cache-busted imports, `afterAll(mock.restore)` per feedback_bun_mock_pollution). The 100-concurrent dedupe and restart-survival claims need real SQL semantics: unit file proves the claim logic against the in-repo fake only for control flow; the REAL proof (advisory lock + PK conflict + survive reconnect) is in the real-Postgres e2e. PGlite vs postgres:16 divergence (known: NOT NULL, pooled search_path, constraint re-apply, advisory-lock semantics) is why the e2e is mandatory and why we avoided expression/partial index claims. e2e file `hub/test/e2e/cap-qc.test.ts` has exactly ONE gated test (one skip; `skip_max` 260 vs 259 actual leaves one slot) and calls helpers in `hub/test/e2e/cap-qc-checks.ts`, following `task-qc-checks.ts` connection/cleanup conventions (REMO_E2E_DB_URL only, scratch-prefix cleanup, env restore). If check-baseline/qc.yaml do not pick up that filename, rename to `cap-qc.e2e.test.ts`.

## Out of scope (reaffirmed)
Raising/relaxing any cap; retrying capped work; QC of QC-origin cap-hits; >1 run per cause per window; a new engine; human cap-hit QC; any UI; edits to `task-qc.ts`, `task-qc/*` (read only), `gates.ts` (no change planned), CLAUDE.md, prod env flips (owner-only cutover).

## Spec drift to record
- 09-SPEC section 5 partial unique index replaced by `cap_qc_claims` (D-04).
- origin enum gains 'unknown' (D-03). Ledger disposition vocabulary gains `escalated_not_eligible`, `escalated_spend_cap_exceeded`.
- "attributed from token_usage" realized via session->task join, with exact attribution from counterKey where available (D-07).
- CQ-04 vs CQ-01 interaction (D-08).
- `TaskQcOrigin` is `schedule|run_now`; Phase 9 uses `run_now`.
