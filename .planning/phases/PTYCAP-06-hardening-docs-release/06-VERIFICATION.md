# PTYCAP-06 Verification (rule-13, Claude seat)

PR #555, head d87c4fcc, base phase-ptycap-09-cap-hit-qc-trigger-r2. Read-only; one targeted run (`bun test hub/test/e2e/pty-gate.e2e.test.ts` with no DB env: 0 pass / 6 skip / 0 fail, clean skip).

## Criterion 1 - real-Postgres e2e: PASS
- `hub/test/e2e/pty-gate.e2e.test.ts:13-14` gates on `REMO_E2E_DB_URL` with `describe.skip`, same pattern as `orchestrator-tokencap.e2e.test.ts:30-31`.
- Wired into CI: `.woodpecker/qc.yaml:33` sets `REMO_E2E_DB_URL`; `package.json:19` `orchestrator:e2e` globs `hub/test/e2e/*.e2e.test.ts` (run at qc.yaml:56) and `check-baseline` runs each file.
- Assertions match real code:
  - Human over-cap reason `over_daily_token_cap:` = `gates.ts:273`; 1.4B cache-read vs 20M default (env deleted at :32); human chain skips governors, so kill switch never gates a human (`pty-preflight.ts:216`, `:225`).
  - Flag OFF -> `automation_blocked_on_pty:automation` = `pty-preflight.ts:199-201` + `governed-pty.ts:142-146`.
  - Kill-switch halt -> `automation_blocked_on_pty:automation:automation_halted:user` is the first thing after the flag (`pty-preflight.ts:217-223`, `automation-controls.ts:158`); ledger stays 0.
  - Admit after release: one ledger row; same turn token is idempotent (`automation-controls.ts:384-391`). Rate cap set to 100 (:34), so `governor_unconfigured:inject_rate` cannot fire. Actor `automation` is a valid `PtyPreflightActor` (`pty-preflight.ts:60`).
  - Missing counter key -> `lifetime_counter_key_missing` (`automation-controls.ts:294`; also `pty-preflight.ts:243`).
- Ledger columns, `token_usage` columns and the CHECK constraints match `schema.sql:1394-1405`, `:1675-1705`.
- Cleanup in `afterAll` is user/key-scoped. The kill-switch release has a `finally`.
- Claimed pre-existing coverage verified: `hub/test/e2e/automation-controls-checks.ts` (reserve, lifetime cap, rate, engage/release at :72-196), run from `orchestrator-tokencap.e2e.test.ts:172-173`. The plan's gap table is accurate.
- Limit: not run against Postgres here (none available); Woodpecker postgres:16 is the proof. Static trace found no mismatch.

## Criterion 2 - CLAUDE.md + docs: PASS
- CLAUDE.md adds the `REMO_CAP_QC_*` env bullet and a docs-map row. Names match `hub/src/cap-qc/flags.ts:5-8`. Linked docs exist (`cap-hit-qc.md`, `self-heal-routing.md`, `ptycap-05-proof-runbook.md`).
- `docs/usage-cost.md` Phase 6 section is accurate except the supervisor sentence (see C3).
- docs:sync: the diff touches no `hub/src` route, no `web/src`, and no `docs/openapi.json`, so there is nothing to drift. I did not re-run docs:sync.

## Criterion 3 - version lockstep: PARTIAL
- hub/web `0.0.1` -> `0.1.0` matches `_openapi.ts:1766` and `docs/openapi.json:5` (`0.1.0`). PASS.
- Baseline: pass 3802 unchanged, skip 345 -> 351, skip_max 351, total 4147 -> 4153; 3802+351 = 4153. Bun reports 6 skips for the file (4 cases + 2 hooks), matching the note. PASS.
- **BLOCKER (docs accuracy), `docs/usage-cost.md:832` and the plan's task 4: "no supervisor code changed in PTYCAP since `supervisor-v0.14.5`, so no supervisor release" is FALSE.**
  - Since that tag `supervisor/` changed under PTYCAP: PTYCAP-01 `22cb1879` (`pty-usage-emitter.ts`, `pty-transcript-tail.ts`), PTYCAP-04 `ab69c428` (version bump to 0.15.1, `pty-usage-tail.test.ts`), PTYCAP-05 `f4749576` (`claude-runner.ts`, `session-bridge.ts`, `types.ts`, turn_id).
  - None of those commits is contained in any `supervisor-v*` tag; the newest tag, local and remote, is v0.14.5, while `tauri.conf.json:4` is 0.15.1.
  - CLAUDE.md already states the corrected PTY usage emitter (supervisor 0.15.1) needs a signed MSI. The new doc line contradicts it.
  - Not a code defect. "Supervisor untouched" holds for THIS PR's diff, but not as the justification for skipping a supervisor release.

## Ship verdict: PARTIAL - ship after one doc fix
Reword `docs/usage-cost.md:832` to say the supervisor release is pending: PTYCAP-01/04/05 supervisor changes are unreleased since v0.14.5, and a signed `supervisor-v0.15.1` tag push is the owner's call. Fix the plan/summary text to match. No code change is required; criteria 1 and 2 pass.
