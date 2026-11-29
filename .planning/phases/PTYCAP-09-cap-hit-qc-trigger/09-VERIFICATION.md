---
phase: PTYCAP-09-cap-hit-qc-trigger
verified: 2026-11-29
status: passed_with_open_items
pr: 554 (head dbb18c8f, branch phase-ptycap-09-cap-hit-qc-trigger-r2)
verifier: Claude (independent rule-13 seat; Codex PASSed r3)
---

# PTYCAP-09 Verification

Method: read diff `origin/main...HEAD` and the cap-qc source; ran 2 targeted tests (counter-key-assignment-guard 11/11, reserve-caller-guard 10/10, both green). Full suite, real-Postgres e2e, token-cap-coverage, kill-switch-coverage, pty-door-guard were NOT run locally (Woodpecker only); those were verified statically below.

## Success criteria

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | Cap-hit fires ONE bounded pass of the Phase-8 engine, scoped to the cause | PASS | `run.ts` calls `runTaskQcPass({scope:{taskIds:candidates}})` with one deadline (`bound`, 60s) + 5s `cleanup` race; only reachable after `claimQcRun` returned claimed (`handle.ts` claim -> `run`) |
| 2 | Anti-recursion FIRST (AR-1) | PASS | `handle.ts:22` `if (event.origin==='task_qc'){escalate; return}` is the first statement, before flags/dedupe/enqueue. `origin.ts` precedence: `taskqc:` counterKey and `task_qc` beat explicit origin and `human`. Runner's own slot refusal re-enters as `origin:'task_qc'` (`run.ts` reserve-refused branch). Tests: `cap-qc-anti-recursion.test.ts` (all flag combos, recursion closure) |
| 3 | Dedupe (AR-2) | PASS | DB claim table `cap_qc_claims` PK `(user_id,cap,task_key,window_bucket)`, advisory-locked tx, DB-clock bucket (`budget.ts` `claimQcRun`, `dal.ts`); 50-way concurrent + restart survival in e2e `cap-qc-checks.ts` (CI-only, unrun locally) |
| 4 | Daily ceiling fails closed | PASS | `flags.ts:capQcDailyRuns` non-positive-integer => 0; rolling-24h count in the claim tx; `no_budget` escalates |
| 5 | Throttle | PASS | `cap_qc_escalations` PK `(user_id,cap)` atomic upsert; `escalationThrottleMs` invalid => default; slot released on send failure |
| 6 | Kill-switch and spend-cap probes | PASS | `budget.ts` `killSwitchHalted` / `spendCapExceeded` both return true on error (fail closed); `eligibilityBlock` runs pre-claim (`handle.ts`) and again immediately before the engine pass (`run.ts`); `programmatic_halt` treated as spend state; `haltCheck` passed into engine |
| 7 | Lifetime slot released on every exit | PASS (note) | `run.ts` catch: releases when `slotHeld` or reserve timed out, unless `engineDone` (fixes may have applied => slot spent, deliberate, QC r1 MAJOR fix). Eligibility-block branch releases explicitly. Minor: an engine throw after partial fix application releases the slot (conservative direction, not a leak) |
| 8 | No CLI/session spawn from cap-qc | PASS | `grep` of `hub/src/cap-qc` finds no `launchSessionForUser`, `dispatch(`, `term.*`, `session.start`, `gates:`; `cap-qc-no-spawn-guard.test.ts` scans forbidden tokens + value-import of `dispatch/pipeline` (type-only allowed) with a mutate-and-fail check |
| 9 | Flag OFF = true no-op | PASS | `pipeline.ts` `observeCapSkip`: one sync env read (`flags.ts` is an import-free leaf), return before the dynamic `import('../cap-qc/emit.ts')`; outcomes unchanged (emit is `void`, `.catch`, try/catch). `cap-qc-flag-off.test.ts` |

## Conflict-resolution checks

| Item | Verdict | Evidence |
|---|---|---|
| `schema.sql` idempotent DDL, `heal_events` kept | PASS | Diff is a pure +37-line append of 3 `CREATE TABLE IF NOT EXISTS` + 2 `CREATE INDEX IF NOT EXISTS`; no UPDATE/DELETE; `heal_events` still present (19 matches); Phase-8 `task_qc_findings` intact |
| `pipeline.ts` | PASS | `proofRunId` field untouched; `origin?` added alongside; observer only at the two cap-bearing skip exits |
| `inject.ts` | PASS | Both `DispatchRequest` literals keep `counterKey`, `origin:'orchestrator'` AND the `proofRunId` spread |
| `docs/usage-cost.md` | PASS | Single appended pointer line; `docs/cap-hit-qc.md` exists (plan artifact) |
| gates.ts / task-qc untouched | PASS | `git diff --stat` empty for `dispatch/gates.ts`, `hub/src/task-qc/`, `scheduler/senders/task-qc.ts` |

## Guard checks

- Token cap: cap-qc defines NO dispatch gate list, so `token-cap-coverage` has nothing new to scan; the added `origin` props are on existing lists only. PASS (static).
- Counter-key allowlist: ran green. `automation-controls.ts` composes `taskqc:<id>` from a family constant (no quoted literal), `reserveInject(` stays inside the controls module (reserve-caller-guard green).
- pty-door: cap-qc emits no `term.*` and never reaches the PTY; only guard edit is a read-only `cap-qc/origin.ts` entry in `human-interactive-flag-guard` ALLOWED. PASS (static; test not run locally).
- Kill-switch coverage: no new machine gate list added. PASS (static).

## Open items (non-blocking)

1. QC evidence is one external family (Codex) + this Claude seat; Grok/agy not run. CI (Woodpecker `qc`, postgres:16, `check-baseline`) is the remaining gate: real-Postgres e2e `cap-qc.test.ts` + `cap-qc-checks.ts` have never run on this host.
2. Documented spec deviations accepted as conservative: unattributed hits escalate (no QC); direct gate paths outside `dispatch()` (pty-preflight, cloud send, task-qc sender) emit no CapHitEvent in v1 (CQ-01 "every gate" only partially met); deduped losers not ledgered; at-most two emails possible on an unfixable run.
3. Cosmetic: orphaned doc-comment line above `handleQcOrigin` in `run.ts` `RunDeps`.
4. Arming order per `docs/cap-hit-qc.md`: `REMO_TASK_QC_ENABLED` first, then `REMO_CAP_QC_ENABLED`; both ship OFF, so no cutover occurs with this PR.

## Ship verdict: SHIP-WITH-OPEN-ITEMS

No blocking findings. Merge gated on green Woodpecker CI.
