---
quick_id: 261230-lj3
head: e154732
verified: 2026-12-30
status: passed
score: 5/5 must-haves verified
---

# Verification: deferred one-time work items must not be dropped

Scope includes the two changes approved after plan check: truth 1 covers kill-switch holds only,
and plan truth 4 and Task 3 are replaced by `deferWork()` inside `markSkipped`.

## Truths

| # | Truth | Result | Evidence |
|---|---|---|---|
| 1 | A held, unclaimed item stays `queued` however old | VERIFIED | `work-dal.ts` `loadOpenWorkRuns` excludes `queued` rows whose once task is enabled. Probe: 10h old item, `fire()` under halt did not claim, reaper left it, release then `fire()` dispatched it. |
| 2 | The ceiling runs from the claim | VERIFIED | `GREATEST(created_at, completed_at)`. E2E test: claimed 1 min ago survives; claimed 46 min ago and task-less rows are reaped. |
| 3 | A kill-switch refusal after the claim leaves the row `queued` and re-dispatchable | VERIFIED | `dispatch.ts` `markSkipped` calls `deferWork`, which re-arms the task and requeues the row in one statement. Probe: halt, release, `fire()`, `dispatched`. |
| 4 | Grace replay and promoted waiters are deferred too (replaces plan truth 4) | VERIFIED | Both use the same `store.markSkipped`. Probe: a promoted waiter and a replay under halt both ended `queued` with the task enabled; the waiter then dispatched after release. |
| 5 | `markWorkVerifying=false` stops publishing | VERIFIED | `finalizeWorkFromReply`: `if (!open) return`, before push, QC and publish. Covered in `ext-work-reply.test.ts`. |

## Artifacts and links

- `work-dal.ts`, `dispatch.ts`, `work-deferred.e2e.test.ts`: present and wired.
- `senders/work.ts`: unchanged, as approved. Its `rearmOnceTask` is a no-op after `deferWork`.
- `payload.work_id -> work_runs.id`: set at `api/ext.ts` enqueue.
- The pre-claim halt check and the dispatch gate use the same user and session, so no re-arm loop.
- `claimOnceTask` writes `completed_at`; `deferWork` and `rearmOnceTask` remove it.

## Runs (scratch database, since dropped; the shared one was not touched)

`work-deferred` e2e 4 pass; `ext-work-*`, `once-*`, `kill-switch-coverage`, `token-cap-coverage`
all pass; `tsc --noEmit` exit 0. Full `check-baseline` not run.

## Residuals (outside the must-haves, not gaps)

1. **A parked-offline item still expires during a halt.** First attempt parks (agent offline), the
   switch is engaged, the agent does not reconnect within the 10 min grace: `onParkExpire` writes
   `skipped/session_offline` and the task stays disabled. Reproduced in the probe. This is an offline
   expiry, not a refusal. The same path applies if an engage lands between the pipeline's pre-launch
   halt check and the launch's own check (narrow race, from reading the code).
2. **A reap during `verifying` does not stop an in-flight publish.** The new check runs only when the
   reply arrives. Behavior predates this change.
3. **Malformed `payload.completed_at`** (reachable by a user patching their own work task, from
   reading the code) would make the `::timestamptz` cast fail the whole reaper query.
