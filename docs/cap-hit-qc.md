# Cap-hit QC trigger (PTYCAP Phase 9)

A cap block stops being a dead end. When a dispatch is skipped by a cap gate, the hub emits ONE typed
cap-hit event with the attributed cause, and (flag ON) runs a single bounded, non-recursive pass of the
Phase 8 task-quality engine scoped to that cause, or escalates to the owner by email. Source of truth:
`.planning/phases/PTYCAP-09-cap-hit-qc-trigger/09-CONTEXT.md` and `09-SPEC.md`. Code: `hub/src/cap-qc/`.

Flag OFF (default): a cap-hit behaves exactly as before. The only cost is one synchronous env read per
skip exit in `dispatch()`; `emit.ts` is not even loaded.

## Flow

```
dispatch() skips on a cap gate reason
  -> observeCapSkip (pipeline.ts): REMO_CAP_QC_ENABLED off => return
  -> emit.ts emitCapHit (fire-and-forget, never throws; 30s in-process storm guard, NOT authoritative)
       capFromReason -> inferOrigin -> attribute (token_usage share, or exact task:<id> budget key)
  -> handle.ts handleCapHit
       1. origin === 'task_qc'          -> escalate(qc_origin), spawn NOTHING   (anti-recursion, AR-1)
       2. origin human | unknown        -> escalate(not_eligible)               (notify-only)
       3. REMO_TASK_QC_ENABLED off      -> escalate(engine_off)
       4. kill switch engaged           -> escalate(kill_switch)                (fails closed)
       5. a spend cap already exceeded  -> escalate(spend_cap_exceeded)         (fails closed, D-08)
       6. no attributable candidates    -> escalate(unattributed)               (never a user-wide audit)
       7. claimQcRun (one tx, per-user advisory lock):
            existing claim for (user, cap, task_key, window) -> deduped (silent)
            rolling-24h claims >= REMO_CAP_QC_DAILY_RUNS     -> escalate(no_budget)
            else INSERT claim                                -> claimed
       8. claimed -> cap_hit_events ledger row -> run.ts runCapQc
            claim a task_qc run, reserve the QC counter slot, runTaskQcPass(scope = candidates),
            digest, finalize. Nothing applied -> escalate(unfixable).
```

The runner never dispatches, injects, launches a session, retries the capped work, raises a cap or sets
env. `hub/test/cap-qc-no-spawn-guard.test.ts` pins this structurally. A cap-hit raised inside the QC run
re-enters `handleCapHit` with `origin: 'task_qc'` and stops at step 1.

## Event shape (`CapHitEvent`, `hub/src/cap-qc/types.ts`)

`user_id`, `cap`, `origin`, `reason` (gate string with the number), `task_id`, `session_id`,
`top_spender_task_id`, `share_pct`, `candidates` (top-3 attributable task ids; the ONLY scope a pass may
use), `observed_at`.

## Gate reason -> cap

| Reason prefix | cap |
|---|---|
| `over_daily_token_cap` | `daily_token` |
| `over_daily_cost_cap` | `daily_cost` |
| `over_session_inject_rate` | `session_inject_rate` |
| `lifetime_inject_exhausted` | `lifetime_inject` |
| `programmatic_credit_halt` | `programmatic_halt` |

## Origin

`DispatchRequest.origin` is set only by allowlisted server dispatchers (`cap-qc-origin-guard.test.ts`);
no client ingress assigns it. `inferOrigin`: explicit `origin`, else `humanInteractive` => `human`, else a
`taskqc:` counter key => `task_qc`, else `unknown`.

| Origin | Behavior |
|---|---|
| `scheduler`, `orchestrator`, `error_capture`, `feedback` | eligible: may trigger a QC pass |
| `task_qc` | escalate only, never spawns (anti-recursion) |
| `human`, `unknown` | notify-only email, no QC |

## Env knobs

| Env | Default | Invalid value |
|---|---|---|
| `REMO_CAP_QC_ENABLED` | OFF (`1\|true\|yes\|on`) | OFF |
| `REMO_CAP_QC_DAILY_RUNS` | 3 per user per rolling 24h | non-positive-integer => 0 (always refuse: FAILS CLOSED) |
| `REMO_CAP_QC_DEDUPE_WINDOW_MS` | 86400000 | default (never "no dedupe") |
| `REMO_CAP_QC_ESCALATION_THROTTLE_MS` | 3600000 | default (never "no throttle") |

Fail-open vs fail-closed asymmetry: the budget ceiling, spend probe and kill-switch probe all fail
CLOSED (error => refuse and escalate). Dedupe and throttle windows fall back to their defaults, which are
both protective. Escalation email send failure releases the throttle slot so the next hit re-sends.

## Tables (additive, idempotent in `hub/src/db/schema.sql`)

- `cap_hit_events` - append-only audit ledger (id, user_id, cap, origin, task_id, session_id,
  top_spender_task_id, share_pct, window_bucket, disposition, qc_run_id, created_at).
- `cap_qc_claims` - the dedupe + budget authority. PK `(user_id, cap, task_key, window_bucket)`. Lives
  apart from the ledger so a later disposition write can never release a claim. Survives restart.
- `cap_qc_escalations` - PK `(user_id, cap)`, `last_sent_at`; atomic upsert wins once per window.

## Dispositions (`cap_hit_events.disposition`)

`qc_enqueued`, `deduped`, `escalated_qc_origin`, `escalated_no_budget`, `escalated_kill_switch`,
`escalated_unfixable`, `escalated_not_eligible`, `escalated_spend_cap_exceeded`.

## Escalation email

Plain fixed template, ASCII only, one per (user, cap) per throttle window. Subject
`Automation limit reached: <cap>`. Body lines: cap, limit reading, cause (task id and share, or
unattributed), what QC tried, what to do (per-cap remediation), throttle note. Every DB-derived value passes
`safeText` and is HTML-escaped. Sent through `lib/email.ts` (`from_inbox_id`).

## Deviations from spec

- Unattributed cap-hits (no candidate task) escalate and never run QC: scope may only narrow, so a user-wide audit is not a fallback.
- The dedupe/budget claim lives in a `cap_qc_claims` table (PK `user_id, cap, task_key, window_bucket`, advisory-locked tx) instead of a partial unique index on the ledger. The window bucket and rolling-24h cutoff come from the Postgres clock inside that transaction, not the app clock.
- Deduped losers are not written to the `cap_hit_events` ledger; only claimed and escalated decisions have rows.
- A claimed run that ends unfixable can produce two emails: the Phase 8 digest (if findings exist) and the throttled cap escalation.
- Direct gate paths outside `dispatch()` (pty-preflight, cloud/send, the Phase-8 sender) emit no `CapHitEvent` in v1. Follow-up.
- CQ-04 is read conservatively: if the cost or token cap is already exceeded (or the cap-hit is `programmatic_halt`), the hit escalates and no QC run starts. The same check is repeated right before the engine pass.
- Bounded admission in the emitter (32 in flight globally, 4 per user) sheds excess events with a log line; DB dedupe remains the authority.

## Runbook

Read the ledger:

```sql
SELECT created_at, cap, origin, disposition, top_spender_task_id, share_pct, qc_run_id
  FROM cap_hit_events WHERE user_id = '<uuid>' ORDER BY created_at DESC LIMIT 50;
```

Arm in this order: (1) `REMO_TASK_QC_ENABLED` (and observe Phase 8 reports), (2) `REMO_CAP_QC_ENABLED`.
The trigger cannot outrun its engine: with the engine off every eligible hit escalates as `engine_off`.
Roll back by unsetting `REMO_CAP_QC_ENABLED`; no data cleanup needed.

D-08 spend-cap rule: if the token or cost cap is ALREADY exceeded, no QC pass starts (a QC run itself
spends tokens and must not deepen an overspend). The owner is emailed instead. This is the conservative
reading; relaxing it needs owner sign-off.

## Tests

Unit: `hub/test/cap-hit-event`, `cap-qc-{attribution,anti-recursion,budget,dedupe,escalation,fix-cause,
flag-off,origin-guard,schema,no-spawn-guard}`. Real Postgres (Woodpecker `qc`, postgres:16 only):
`hub/test/e2e/cap-qc.test.ts` (real `dispatch()` scenario, one gated test) and `cap-qc-checks.ts` called from
`schema-double-apply.e2e.test.ts` (DDL convergence, 50-way concurrent claim, restart survival, ceiling,
throttle).
