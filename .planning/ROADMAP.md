<!-- updated: 2026-07-12 -->

# Roadmap — Milestone PTYCAP (Token-Gate the Interactive PTY Path)

> **This milestone blocks every other milestone.** The owner has decided the orchestrator will
> drive the interactive PTY (see `.planning/PROJECT.md` → Position on Anthropic). The PTY path
> currently has **no token ceiling** — usage is recorded only post-hoc, and `dailyCostCapGate` is a
> *dollar* cap, which is theatre on a flat-rate subscription. Arming automation on the PTY before
> gating it points the exact gun that killed the owner's Max subscription on 2026-07-11.
>
> Prior-milestone roadmaps archived under `.planning/milestones/`. Phase dirs are milestone-scoped
> (`PTYCAP-NN-slug`).

## Hard invariants (encoded in every phase's success criteria)

- **No provider API key on the PTY path — ever.** The argv allowlist-of-one, `env-sanitize.ts`, and
  the no-API-key guard tests stay green. Relaxing *human-only* does NOT relax *no-API-key*.

- **The actor is server-inferred, never client-asserted** (cookie ⇒ human, api_key ⇒ agent). A
  spoofed `source` field must never be able to impersonate a human turn.

- **No dispatch path may spend outside the gate chain.** `hub/test/token-cap-coverage.test.ts`
  scans every `gates: [...]` in `hub/src` and fails CI on omission. Anything that spawns a CLI turn
  *outside* `dispatch()` (e.g. the supervisor's circuit-breaker probe) is a defect, not an exception.

- **Caps are denominated in tokens.** Dollars are advisory.
- Additive idempotent DDL only (`schema.sql` re-runs every boot); backfills → `hub/scripts/` one-shots.

## Phases

- [x] **Phase 1: PTY Token Accounting** — live, mid-turn token accounting for a PTY turn (post-hoc is too late; a TUI turn can run for many minutes).
- [x] **Phase 2: PTY Pre-Flight Gate** — a programmatic turn cannot be written to the PTY without passing the full gate chain.
- [x] **Phase 3: Governed-Automation Guard** — `humanOnlyPtyGate` → `governedAutomationPtyGate`, new flag, default OFF.
- [x] **Phase 4: Lifetime Inject Counter + Kill Switch** — rate ceilings don't stop a slow grind; add a lifetime per-task counter and a real kill switch.
- [x] **Phase 5: Throwaway-Repo Due→PR Proof** (code merged; live proof SC-2/SC-3 owner-gated, see delivery notes) — prove the thing actually works, once, on a repo nobody cares about.
- [x] **Phase 6: Hardening + Docs + Release** (merged #555 6a822e0c; deployed + smoke-verified 2026-11-29; supervisor-v0.15.1 tag pending) — real-Postgres e2e, docs, version bump, ship, smoke-verify.
- [x] **Phase 7: Unified Self-Heal Routing** — ONE heal pipeline fed by EVERY failure source; live-session-first routing; fail fast as `no_routable_session` instead of hanging 6h.
- [x] **Phase 8: Periodic Task QC + Optimization** — a bounded meta-task auditing every `scheduled_tasks` row; allowlisted auto-fixes only; everything else is an emailed proposal.
- [x] **Phase 9: Cap-Hit → QC Trigger** (merged #554 cd166f96) — a cap-hit fires ONE bounded, non-recursive QC pass that fixes the cause or escalates to the human.

> **Phases 7–9 are specified now, BUILT LATER.** They are written during PTYCAP so the design exists
> before the capability is armed — but they are **not buildable until PR #346 lands and Phases 1–4
> are green**. They ARM unattended AI spawning in response to failures: the same capability class
> that burned the owner on 2026-07-11. The Phase-4 **lifetime inject counter + kill switch are a hard
> precondition** for any failure-triggered spawn. Phase 7 additionally **rebases on PR #346**, which
> currently owns `hub/src/scheduler/senders/triage.ts`, `hub/src/dispatch/gates.ts`,
> `hub/src/db/supervisor-dal.ts`, `hub/src/sessions/stale-run-reaper.ts` and the four dispatchers.

## Phase Details

### Phase 1: PTY Token Accounting

**Goal**: The hub knows what a PTY turn is spending *while it spends it*, not after.
**Depends on**: #346 (token gate on all stream-json paths) merged.
**Success Criteria**:

  1. (SC-1) A live PTY turn's token usage is observable mid-turn, not only on completion.
  2. (SC-2) Interactive and programmatic usage remain in separate buckets (the metering early-warning signal).
  3. (SC-3) A long-running TUI turn that crosses the ceiling mid-flight is detectable.

**Plans:** 4/4 plans executed

Plans:

- [x] 01-01-PLAN.md — TRACER: one PTY assistant turn's tokens reach the ledger end-to-end (supervisor transcript tail → `usage_event` tagged `pty-interactive` → `token_usage.runner_type`)
- [x] 01-02-PLAN.md — SC-2: bucket split proven at the DAL, the zod WS contract, the DDL source, and the live Postgres CHECK constraint; untagged frames still record as `stream-json`
- [x] 01-03-PLAN.md — SC-3 mid-flight visibility of `getTodayTokenTotal()`, plus the Pitfall-1 hub-side-fs guard canary and the ASVS-V4 transcript path-containment negative test
- [x] 01-04-PLAN.md — wire the SC-1 proof into the Woodpecker PR gate, re-measure `tools/regression-baseline.json`, document the path and its four explicit deferrals

### Phase 2: PTY Pre-Flight Gate

**Goal**: No programmatic turn reaches the PTY without passing the full gate chain.
**Depends on**: Phase 1.
**Success Criteria**:

  1. A programmatic write to the PTY passes `[thresholdGate, dailyTokenCapGate, dailyCostCapGate, sessionInjectRateGate]` or it does not happen.
  2. `token-cap-coverage.test.ts` is extended to cover the PTY path.
  3. Human turns are unaffected — a human at a keyboard is never gated by an inject-rate ceiling.

**Status**: Done. See `.planning/phases/PTYCAP-02-pty-preflight-gate/02-01-SUMMARY.md`
and [docs/usage-cost.md](../docs/usage-cost.md) §"PTYCAP Phase 2". Built
`hub/src/dispatch/pty-preflight.ts` (the exact SC-1 chain, plus a human variant
without the inject-rate ceiling, SC-3), wired it into `hub/src/ws/client.ts`'s
`term.input` relay (checked on every frame that can submit a prompt — CR/LF or
any escape not known to be safe, e.g. a CSI-u Enter — never on plain typing,
navigation or Ctrl-C/Esc; fail-closed), and extended
`token-cap-coverage.test.ts`'s known-dispatchers list (SC-2). No admission path
yet exists for a non-human actor to reach a PTY (Phase 3 is what opens that
door) — the automation chain is built and unit-proven now so Phase 3 has a
tested seam rather than inventing gate wiring at the same time it relaxes the
human-only invariant. Note for SC-3: human submits ARE checked against the usage
threshold, token cap and cost cap — SC-3 exempts humans only from the inject-rate
ceiling (and the programmatic-credit halt).

### Phase 3: Governed-Automation Guard

**Goal**: Automation may drive the PTY, but only under governance.
**Depends on**: Phase 2 (the gate must exist before the door opens).
**Success Criteria**:

  1. `humanOnlyPtyGate` becomes `governedAutomationPtyGate`: a non-human actor is admitted **only** when carrying token cap + inject-rate ceiling + lifetime counter + kill switch.
  2. Actor remains server-inferred. A spoofed `source` cannot impersonate a human (negative test).
  3. Flag-gated, **default OFF**. A true no-op when off.
  4. The no-API-key and argv-allowlist guard tests still pass unchanged.

### Phase 4: Lifetime Inject Counter + Kill Switch

**Goal**: A slow grind is as impossible as a fast loop.
**Depends on**: Phase 3.
**Success Criteria**:

  1. A **lifetime** per-task inject counter (4/hr forever is still 35,000/year).
  2. An owner-facing kill switch halts all automation immediately, hub-wide and per-session.
  3. Alarm emails the owner at 60% of the daily token ceiling.
  4. Default daily token cap lowered from 50M to a survivable figure (~20M).

**Hand-off from Phase 3**: DELIVERED in Phase 4. The fail-closed `kill_switch` and `lifetime_counter` governor bodies in `hub/src/dispatch/governed-pty.ts` are now real; an admitted automation PTY turn is COUNTED in a durable append-only ledger (`automation_inject_ledger`) by an atomic reserve-before-send. See [docs/usage-cost.md](../docs/usage-cost.md) "PTYCAP Phase 4".

**Delivery notes (Phase 4)**: the lifetime cap is LITERAL (default 1000 per counter key, env-raisable, owner reset, one-shot warning page at 80 percent and an exhaustion page); `POST /api/sessions/heal` is classified a machine surface; with `REMO_GOVERNED_AUTOMATION_PTY` ON the ask, work and telegram governed lists carry no counter key, so the `lifetime_counter` governor refuses `lifetime_counter_key_missing` until Phase 5/7 supply keys (fail closed, flag default OFF). The 20M default token cap applies only where `REMO_ORCHESTRATOR_DAILY_TOKEN_CAP` is unset.

**Deferred to Milestone GOV (from Phase 4)**: a Telegram or UI kill-switch trigger; opt-in `stop_running` cancellation of active runs once automation ownership is tracked; a counter policy for QC keys (Phases 7/8) beyond the heal key; the cap-hit QC kind (Phase 9).

### Phase 5: Throwaway-Repo Due→PR Proof

**Goal**: The orchestrator produces one reviewable PR, unattended, on a repo nobody cares about.
**Depends on**: Phase 4.
**Success Criteria**:

  1. Branch-only. **Never merges to main.** One whitelisted repo. Hard budget.
  2. It produces a reviewable PR with a green CI check, or it cleanly does nothing and says why.
  3. This has **never once happened**. Until it does, the orchestrator is unproven and unsellable.

**Plans:** 9 plans (the live proof is OWNER-GATED; these plans build, test and document the machinery and the arming runbook, they arm nothing)

Plans:
- [x] 05-01-PLAN.md -- tracer (armed run to terminal outcome through every layer, flag OFF a true no-op) + orchestrator_proof_runs state layer + ProofGithub contract and fake (wave 1)
- [x] 05-02-PLAN.md -- read-only GitHub adapter + protection assertion/freeze/drift (ruleset shape, zero bypass, permission probe) (wave 2)
- [x] 05-03-PLAN.md -- hub verifier: default-branch advance via compare, PR scope, CI/green decision (wave 2)
- [x] 05-04-PLAN.md -- read-only GET /api/orchestrator/proof + OpenAPI + docs:sync (wave 2)
- [x] 05-05-PLAN.md -- proofBudgetGate + proofProtectionGate in both orchestrator gate lists, coverage scans, merge-routing refusal (wave 3)
- [x] 05-06-PLAN.md -- ordered evaluators, tick-side budget termination, inject-outcome mapping, counter-key pin (wave 3)
- [x] 05-07-PLAN.md -- arm/disarm/enable cores + operator CLI (exactly-one allowlist, frozen budget and protection) (wave 3)
- [x] 05-08-PLAN.md -- flag-OFF differential matrix, real-Postgres proof helper (CI only), baseline (wave 4)
- [x] 05-09-PLAN.md -- owner runbook (permissions, repo + ruleset, ordered rollback), CLAUDE.md/docs, runbook pin test (wave 4)

**Delivery notes (Phase 5)**: the machinery is built and tested against a fake GitHub client and, in CI, against real Postgres; nothing was armed and no flag, GitHub or prod system was touched. The live run is OWNER-GATED (`docs/ptycap-05-proof-runbook.md`); Phase 5 is checked for the merged code only (2026-11-29); SC-3 live proof is still pending, so SC-2/SC-3 are "armed-ready, live proof pending owner GO", never PASS. Deferred: the automation `term.input` PTY producer (D-01, drives the stream-json macro path instead). Recorded dependency: arming refuses `proof_protection_unverifiable` (`bypass_actors_not_visible`) unless the GitHub App token can see ruleset bypass actors (GitHub shows them only to a caller with write access); that is an owner decision about the App's permission level, with no override path.

### Phase 6: Hardening + Docs + Release

**Goal**: Shipped, documented, verified live.
**Depends on**: Phases 1–5.
**Success Criteria**:

  1. Real-Postgres e2e covers the PTY gate + the governed-automation guard + the kill switch.
  2. `CLAUDE.md` env section + `docs/` updated; `bun run docs:sync` clean (docs-drift CI green).
  3. Version bumped in lockstep, deployed, smoke-verified at app.remo-code.com.

### Phase 7: Unified Self-Heal Routing
**Goal**: EVERY failure source (Coolify deploy webhook, scheduled-task failure, error-capture,
feedback intake) feeds ONE heal pipeline with ONE routing decision — not four half-healers. A
failure with nowhere to go fails FAST and says so; it never hangs for six hours.
**Spec**: `.planning/phases/PTYCAP-07-self-heal-routing/07-SPEC.md`
**Depends on**: Phase 4 (lifetime counter + kill switch must exist before failure-triggered spawning
is armed) **and PR #346** (which owns `triage.ts`, `gates.ts`, `supervisor-dal.ts`,
`stale-run-reaper.ts` + the four dispatchers — Phase 7 rebases on it, never races it).
**Success Criteria**:
  1. All four failure sources call ONE `routeHeal()` seam; a guard test fails CI if a source
     constructs its own routing/dispatch.
  2. Routing is: repo session LIVE → dispatch into the live session (no spawn); LIVE-less +
     allowlisted → autospawn via the existing BSA path, then dispatch; LIVE-less + not allowlisted →
     terminal `skipped`/`no_routable_session` within seconds, exactly one notification.
  3. It rides the shared `hub/src/dispatch/` chain (gates → queue → grace → finalize). No
     hand-rolled per-subsystem dispatch (CLAUDE.md invariant).
  4. No heal run can sit `pending` until the 6h `run_timeout` reaper — replayed by the incident
     fixtures (runs `8a6e0534`, `fa377e27`; task `0e16bf38`).
  5. Flag-gated; default OFF is a true no-op reproducing today's behaviour exactly.
**Plans:** 11 plans (validation map: `.planning/phases/PTYCAP-07-self-heal-routing/07-VALIDATION.md`)
Plans:
- [x] 07-01-PLAN.md - heal types, flag/knob config, canonical repo ident, shared counter-key builder (wave 1)
- [x] 07-02-PLAN.md - heal_events ledger DDL + atomic-claim DAL + durable internal-task marker (wave 1)
- [x] 07-03-PLAN.md - flag-OFF characterization traces recorded on unmodified code (wave 1)
- [x] 07-04-PLAN.md - governed launch adapter, shared liveness, launch-primitive run-leak fix (wave 1)
- [x] 07-05-PLAN.md - target resolution + routeHeal live path (tracer) + guards and terminal wrapper (wave 2)
- [x] 07-06-PLAN.md - single-attempt notification, governed autospawn branch, spawn deadline, boot sweep (wave 3)
- [x] 07-07-PLAN.md - per-source sinks (coolify, scheduled-task, error-capture, feedback) (wave 3)
- [x] 07-08-PLAN.md - Coolify + scheduled-task failure sources, incident V1/V2 at source level (wave 4)
- [x] 07-09-PLAN.md - error-capture + feedback sources (wave 4)
- [x] 07-10-PLAN.md - single-seam guard, extended guards, final flag-OFF proof, incident e2e on Postgres (wave 5)
- [x] 07-11-PLAN.md - docs, CLAUDE.md env/map/invariant, docs:sync check, baseline re-measure (wave 6)

### Phase 8: Periodic Task QC + Optimization
**Goal**: A recurring, bounded meta-task audits every `scheduled_tasks` row for failing / silently
skipping / never firing / misconfigured / dead-session-routed, fixes ONLY what is on an explicit
safe-fix allowlist, and emails a PROPOSAL for everything else.
**Spec**: `.planning/phases/PTYCAP-08-task-qc/08-SPEC.md`
**Depends on**: Phase 4 (its own bounded ceiling rides the same counter/kill-switch machinery).
**Success Criteria**:
  1. Six detectors run against real rows and classify without writing: FAILING, SKIP_FOREVER,
     NEVER_FIRED, MISCONFIGURED, DEAD_SESSION, OPTIMIZE.
  2. The auto-fix allowlist is a literal, enumerated set. A fix not on it is IMPOSSIBLE to apply —
     a guard test asserts the writer rejects any unlisted fix kind.
  3. It NEVER auto-disables a task, never mutates another session's in-flight work, and never opens
     a dev loop: its own token ceiling is separate and small (satisfied structurally: the engine is
     deterministic and spends zero model tokens, bounded by deterministic pass bounds and the Phase 4
     lifetime counter).
  4. Everything not auto-fixed becomes one digest email with a proposal per finding.
  5. Flag-gated; default OFF; empty allowlist ⇒ report-only.
**Plans:** 10 plans (5 waves)
Plans:
- [x] 08-01-PLAN.md (wave 1) - DDL (task_qc in the type CHECK, per-user partial unique index, task_qc_findings), four-carrier enum sync, flags + frozen bounds, idempotent findings DAL, strict fake-sql fixture
- [x] 08-02-PLAN.md (wave 1) - shared types + the six pure detectors + audit-set predicate (purity proven)
- [x] 08-03-PLAN.md (wave 2) - TRACER: flag-on fire to finding + digest email; fireTask branch ordering, flag-OFF no-op, atomic single run claim, terminal lifecycle (no post-run/chain)
- [x] 08-04-PLAN.md (wave 2) - safe-fix writer: 3-kind immutable allowlist, one tx per fix (lock, in-flight refusal, audit row), pure fix planner, static never-disables guard
- [x] 08-05-PLAN.md (wave 2) - API guards: system-owned task_qc row (no create/delete, PATCH only enabled + validated cadence/timezone)
- [x] 08-06-PLAN.md (wave 3) - bounded read layer, full runTaskQcPass (report-only default, halt re-check), deterministic bounds, narrowing-only scope, no-model import allowlist guard
- [x] 08-07-PLAN.md (wave 3) - digest hardening (typed fields only, ASCII, command templates), sender lifetime counter + ENGINE failure email, Phase 4 pin-test entries
- [x] 08-08-PLAN.md (wave 3) - boot seed (before registry load + catchup), flag-OFF exclusion in registry/catchup, kill-switch scope pins
- [x] 08-09-PLAN.md (wave 4) - real-Postgres e2e helpers (zero new tests/skips): CHECK/index/NULL anchor/locks/rollbacks/report-only snapshot
- [x] 08-10-PLAN.md (wave 5) - spec supersession (08-SPEC TQC-07, 09-SPEC budget rows), docs, roadmap, baseline, full phase gate

### Phase 9: Cap-Hit → QC Trigger
**Goal**: Hitting a token cap stops being a dead end. It fires a single bounded QC pass that tries to
fix the CAUSE, and escalates to the human when it cannot.
**Spec**: `.planning/phases/PTYCAP-09-cap-hit-qc-trigger/09-SPEC.md`
**Depends on**: Phase 4 **and** Phase 8 (the QC pass IS the Phase-8 engine, re-targeted at one cause).
**Plans**: 1 plan
- [x] 09-01-PLAN.md - cap-hit event, handler, bounded runner, dedupe/budget, escalation, guards, e2e, docs

**Success Criteria**:
  1. A `dailyTokenCapGate` / `sessionInjectRateGate` / lifetime-counter block emits ONE typed
     cap-hit event carrying the attributed cause.
  2. **Anti-recursion (the incident shape):** a cap-hit raised INSIDE a QC run escalates to the human
     and spawns NOTHING. Provable by test: QC-origin cap-hit ⇒ zero QC runs enqueued.
  3. Dedupe: at most one QC run per `(task_id, cause)` per window; the second is dropped, logged.
  4. QC runs on a separate, bounded, non-recursive budget that cannot be raised by a QC run.
  5. Flag-gated; default OFF ⇒ a cap-hit behaves exactly as it does today (email only).

## Progress

| Phase | Status |
|-------|--------|
| 1. PTY Token Accounting | In Progress|
| 2. PTY Pre-Flight Gate | Done |
| 3. Governed-Automation Guard | Complete (4/4 plans) - PR #505 open |
| 4. Lifetime Counter + Kill Switch | Executed (8/8 plans) - QC BLOCKED (2 open races), draft PR #506 |
| 5. Throwaway-Repo Due→PR Proof | Executed (9/9 plans) - QC BLOCKED (2 open MAJOR), draft PR - live proof pending owner GO |
| 6. Hardening + Docs + Release | Not started |
| 7. Unified Self-Heal Routing | Executed (11/11 plans) - QC BLOCKED (1 open MAJOR), draft PR |
| 8. Periodic Task QC + Optimization | Executed (10/10 plans) - QC BLOCKED (1 open MAJOR), draft PR |
| 9. Cap-Hit → QC Trigger | Executed (1/1 plans) - pending /qc, draft PR |

## Dependency graph

```
#346 ──> Phase 1 ──> Phase 2 ──> Phase 3 ──> Phase 4 ──> Phase 5 ──> Phase 6
                                                 │
                                                 ├──> Phase 7 (also rebases on #346)
                                                 │
                                                 └──> Phase 8 ──> Phase 9
```

Phases 1–6 are strictly serial by design. Each is a safety precondition for the next. **Do not
parallelize Phase 3 ahead of Phase 2** — that is the ordering that caused the 2026-07-11 incident.

Phases 7–9 hang off **Phase 4**, not off Phase 6: the lifetime inject counter and the kill switch are
the preconditions that make failure-triggered spawning survivable. Phase 7 and Phase 8 may be built
in parallel once Phase 4 is green (they share no files: 7 owns the heal-routing seam + the four
failure sources, 8 owns a new `task-qc` module + `scheduled_tasks` reads). **Phase 9 must not start
before Phase 8** — it re-uses Phase 8's engine, and building the trigger before the bounded engine
exists recreates the unbounded-loop shape.

## After PTYCAP

Milestone **GOV** (the governance surface: org spend ledger, policy caps, audit, kill switch UI,
receipts page) — that is the product being sold. See `.planning/PROJECT.md` → Planned Milestones.

**Before Milestone MONEY**: run the 48-hour demand test (fleet-ops angle, $99/mo team waitlist,
r/ClaudeAI + HN). It is unrun, it is free, and it is the biggest untested assumption in the project.
