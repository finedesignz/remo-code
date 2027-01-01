# Scheduled Tasks

Hub-side cron scheduler that fires user-defined tasks against connected
Claude Code agents or supervisors on a recurring cadence. Tasks can target
a specific session, a specific supervisor, all of the user's online agents,
or all of the user's online supervisors. Each fire records a run row with
status, cost, duration, and output snippet, and runs stream live progress
to the web UI over WebSocket.

> **Status:** shipped in the `scheduled-tasks` phase. V2 dispatcher lives
> at `hub/src/scheduler/`. The legacy v0 scheduler (`hub/src/scheduler/index.ts`)
> is still wired during the transition and will be removed in a follow-up.

---

## Architecture

```
                ┌──────────────────────────┐
                │  Web UI (SchedulesPage)  │
                └────────────┬─────────────┘
                             │ REST + WS
                             ▼
   ┌─────────────────────────────────────────────────────┐
   │  Hub                                                │
   │  ┌───────────────┐  ┌───────────────────────────┐  │
   │  │ REST routers  │  │ scheduler/                │  │
   │  │ /api/         │──▶│  registry  (Map<id,Cron>)│  │
   │  │  scheduled-   │  │  cron       (validate)    │  │
   │  │  tasks        │  │  dispatcher (fan-out)     │  │
   │  │  /api/        │  │  targets    (resolve)     │  │
   │  │  scheduled-   │  │  session-queue (1+1 cap)  │  │
   │  │  task-runs    │  │  catchup    (boot replay) │  │
   │  └───────────────┘  │  grace      (offline)     │  │
   │                     │  senders/                 │  │
   │                     │    agent.ts   (stdin)     │  │
   │                     │    supervisor.ts          │  │
   │                     │    coolify.ts (log_check) │  │
   │                     │  post-run/                │  │
   │                     │    dispatcher.ts          │  │
   │                     │    chain, email, telegram │  │
   │                     │    webpush, webhook,      │  │
   │                     │    aggregator             │  │
   │                     └───────────────────────────┘  │
   └─────────────────────────────────────────────────────┘
```

### Module map

| Module                                    | Role                                                                   |
|-------------------------------------------|------------------------------------------------------------------------|
| `hub/src/scheduler/cron.ts`               | croner wrapper: `validate`, `nextRuns`, `compilePreset`, IANA TZ check |
| `web/src/lib/cron.ts`                     | API-compatible mirror used by the UI for the "next 3 runs" preview     |
| `hub/src/scheduler/registry.ts`           | In-memory `Map<task_id, Cron>`; load-all on boot, register/replace     |
| `hub/src/scheduler/session-queue.ts`      | **Back-compat shim** over `hub/src/dispatch/session-queue.ts` (1 in-flight + 1 waiter at the time; the pipeline queue is now `REMO_DISPATCH_MAX_WAITERS` deep, default 50). Kept until the Round-2 collapse PR; the scheduler no longer enqueues on it at runtime — session sends use the shared `dispatch()` pipeline's own queue. `scheduler.test.ts` still exercises this shim's functional API as a standalone unit. |
| `hub/src/scheduler/targets.ts`            | Resolves `target_kind` → list of `{kind, sessionId?, supervisorId?}`   |
| `hub/src/scheduler/dispatcher.ts`         | Cost cap, fan-out, per-target run rows, triage routing, route to sender. SESSION targets fall through to the agent sender (which parks offline in the shared grace buffer); SUPERVISOR targets keep the dispatcher's offline pre-check + concurrency gate (park via the shared grace buffer keyed by supervisorId). |
| `hub/src/scheduler/senders/agent.ts`      | **Round-2: thin adapter over the shared `dispatch()` pipeline** for SESSION-targeted runs. Builds prompt + runtime context, a `RunStore` that finalizes the existing `scheduled_task_runs` row via `finalizeRun` (which fires the post-run pipeline), gates `[threshold, dailyCostCap]` (the promotion re-check), offline `replay`/`onParkExpire`, and the Summary directive + `## RUNTIME CONTEXT` block on the SENT string only. Finalize lands via `dispatch.onSessionReply`. |
| `hub/src/scheduler/senders/supervisor.ts` | `run_command` against a supervisor socket (`run_started/output/finished`)|
| `hub/src/scheduler/senders/triage.ts`     | LOCAL-AGENT triage runs through the shared `dispatch()` pipeline (RunStore.onFinalize parses `TriageResult`); SUPERVISOR-spawn triage stays on the legacy `pending` map + `onTriageAssistantMessage` hook (spawn-and-wait, not a queue dispatch). |
| `hub/src/scheduler/senders/coolify.ts`    | Hub-local `log_check` via Coolify deploy/logs API                      |
| `hub/src/scheduler/catchup.ts`            | On boot: walk missed fires per task (cap 100), respect `catchup_policy`|
| _(deleted)_ `hub/src/scheduler/grace.ts`  | **Removed in Round-2.** Offline parking now uses the shared `hub/src/dispatch/grace.ts` buffer (`getGraceBuffer()`): session runs park keyed by sessionId, supervisor runs by supervisorId; drained on the respective reconnect in `hub/src/ws/agent.ts`. |
| `hub/src/scheduler/post-run/dispatcher.ts`| Routes finalized runs to post-run executors per matching condition     |
| `hub/src/scheduler/post-run/schema.ts`    | Zod schema for `post_run_actions` + chain-cycle detector (DFS)         |
| `hub/src/scheduler/post-run/aggregator.ts`| Fan-out aggregator: collects child results, fires post-run actions once|
| `hub/src/scheduler/post-run/template.ts`  | `{{var}}` substitution with optional HTML escape (email variant)       |
| `hub/src/scheduler/post-run/deploy-verify.ts` | **auto-dev P5** `deploy_verify` action: forced Coolify redeploy (`POST /api/v1/deploy?uuid=…&force=true`, `COOLIFY_TOKEN` env) → poll `/health` then probe the REAL routes (`/api/*` + `/openapi.json` + `/docs`; rule 14.4) → per-route pass/fail (401/403→mounted PASS, 404→route-gone FAIL, 502/503/504→runtime-broken FAIL) → report to repo-bound/orchestrator chat. Probe in `hub/src/scheduler/deploy-verify-probe.ts`; client in `hub/src/lib/coolify-client.ts`. Closes the Coolify error→fix→redeploy loop with verification. See `docs/coolify-webhook-migration.md` §2026-05-30. |
| `web/src/components/CronBuilder.tsx`      | Dropdown-driven cron builder (8 modes + presets) used in editor        |
| `web/src/lib/cron-humanize.ts`            | `humanizeCron(expr)` plain-English renderer (builder + list row)       |
| `web/src/lib/format.ts`                   | `formatDuration`, `formatCostUsd`, `formatRelativeAgo` (list chips)    |
| `web/src/lib/scheduled-message.ts`        | `parseScheduledPrefix(text)` — extracts `[scheduled: ...]` pill        |

### REST surface

| Method | Path                                   | Notes                                                           |
|--------|----------------------------------------|-----------------------------------------------------------------|
| GET    | `/api/scheduled-tasks`                 | List user's tasks; each row includes `next_3_runs`, `last_run_cost_usd`, `last_run_duration_ms` |
| POST   | `/api/scheduled-tasks`                 | Create. Validates cron + TZ + `post_run_actions` + cycle check  |
| GET    | `/api/scheduled-tasks/:id`             | Get one (user-scoped); includes `last_run_cost_usd`, `last_run_duration_ms` |
| PATCH  | `/api/scheduled-tasks/:id`             | Partial update                                                  |
| DELETE | `/api/scheduled-tasks/:id`             | Soft remove + unregister cron                                   |
| POST   | `/api/scheduled-tasks/:id/run-now`     | Bypass cron, fire once                                          |
| GET    | `/api/scheduled-task-runs?task_id=...` | Paged run history                                               |
| GET    | `/api/scheduled-task-runs/:run_id`     | One run + in-flight events if subscribed                        |
| POST   | `/api/scheduled-task-runs/:run_id/cancel` | Best-effort cancel — sends to socket and marks `cancelled`   |
| GET    | `/api/profile/cost-today`              | User's running daily spend in USD                               |
| GET    | `/api/tasks/upcoming`                  | Next-N enabled tasks by `next_fire_at` (folded into the single-page "Next run" sort / Upcoming filter; endpoint preserved) |
| GET    | `/api/tasks/activity`                  | User-wide run feed (parked surface — see Activity below)        |
| GET    | `/api/tasks/templates`                 | Static, read-only GSD template catalog (see GSD templates below) |

`run-now` answers `202 { ok, status, run_ids }`. A run the usage threshold or cost cap skips still
has a row, and its id is in `run_ids` (pinned by `hub/test/once-tasks.test.ts`).

### GSD task templates

`hub/src/scheduler/task-templates.ts` is a **static, code-defined catalog** of
GSD presets, served read-only at `GET /api/tasks/templates` (web mirror:
`web/src/lib/gsd-templates.ts`). A template is **pure sugar over the existing
payload** — picking one pre-fills `ScheduleEditor`, then the NORMAL create POSTs
with two **additive, back-compat** payload fields (no new table, no migration):

- `payload.template_id` — provenance tag (`gsd_run | gsd_audit | gsd_review | gsd_plan`).
- `payload.args.gsd` — `{ planFirst, autoMerge }` operator intent the dev
  controller reads without re-parsing the prompt.

| id | Prompt | task_type | Default cron | Auto-merge |
|----|--------|-----------|--------------|------------|
| `gsd_run` | `/gsd-run` | `dev` | `0 */4 * * *` | **OFF** (QC → PR) |
| `gsd_audit` | `/gsd-audit-fix` | `dev` | `0 3 * * *` | OFF |
| `gsd_review` | `/gsd-code-review` | `dev` | `0 9 * * 1` | OFF |
| `gsd_plan` | `/gsd-plan-phase` | `dev` | `0 8 * * 1` | OFF |

All templates use `task_type: 'dev'` — the **live dev-chain root** (the legacy
`continue_dev`/`prompt` enum values were rewritten by the schema.sql migration in
b9edb82). `dev` routes to the agent sender, which runs `payload.prompt` verbatim;
`gsd_run`/`gsd_audit` ride the dev chain + dev controller via their post-run
actions, while `gsd_review`/`gsd_plan` are read/plan-only single turns. v1
**degrades gracefully** to a plain scheduled prompt when the dev controller isn't
active. GSD slash syntax uses a **dash, never a colon**. The cost cap is
**non-bypassable** — templates set nothing special; every run flows through the
shared `dailyCostCapGate`. `auto-name.ts` is template-aware ("Run dev on
`<repo>` every 4h"). Contract test: `hub/test/task-templates.test.ts`.

### WebSocket events (outbound to subscribed clients)

- `scheduled_run_started { run_id, task_id, scheduled_for, target_kind, target_id }`
- `scheduled_run_progress { run_id, ... }` (optional)
- `scheduled_run_finished { run_id, task_id, status, error, cost_usd, duration_ms, output_snippet }`
- `text_delta`, `tool_use`, `tool_result` carry an optional `run_id` so the
  runs drawer can scope the live feed to a single run.

---

## Task model

```ts
type ScheduledTask = {
  id: string
  user_id: string
  name: string                        // composed as `<name_prefix> — <name_suffix>` (or just prefix)
  name_prefix: string | null          // server-computed, locked (see "Auto-name" below)
  name_suffix: string | null          // user-authored free-form note, optional
  task_type: 'prompt' | 'skill' | 'security_scan' | 'log_check' | 'continue_dev'
  target_kind: 'session' | 'supervisor' | 'all_agents' | 'all_supervisors'
  target_id: string | null            // required for session / supervisor
  payload: { prompt?: string, command?: string, args?: any }
  prompt: string                      // mirror of payload.prompt (see "Prompt storage" below)
  cron_expr: string                   // 5-field cron, validated via croner
  timezone: string                    // IANA, validated via Intl.DateTimeFormat
  catchup_policy: 'skip' | 'run_once'
  max_concurrent: number              // currently locked to per-session-queue semantics
  enabled: boolean
  post_run_actions: PostRunAction[]
}
```

### Prompt storage (column ↔ payload sync)

A `dev` task's custom prompt is persisted in **two** places that are kept in
lockstep on every write:

- the top-level **`prompt` column** — the single source of truth; the
  dispatcher's agent sender resolves the run text as
  `payload.prompt || prompt || 'Continue where you left off.'`
  (`hub/src/scheduler/senders/agent.ts` `buildContent`).
- **`payload.prompt`** — the canonical field the web editor reads/writes
  (`web/src/components/ScheduleEditor.tsx`).

Both the CREATE and PATCH handlers (`hub/src/api/scheduled-tasks.ts`) derive a
single `prompt` value (from `payload.prompt`, falling back to a top-level
`prompt` mirror in the request body) and write it to **both** the column and
`payload.prompt`, so they never drift. `updateTaskV2`
(`hub/src/db/scheduled-tasks-dal.ts`) accepts an explicit `prompt` field for the
column. The editor's load path falls back to the column
(`existing?.payload?.prompt ?? existing?.prompt`) so legacy rows that only ever
had the column populated still display.

Legacy rows (prompt in column but empty `payload.prompt`, or the reverse) are
reconciled by the idempotent one-shot
`hub/scripts/sync-task-prompt-payload.ts` (run via
`bun run hub/scripts/sync-task-prompt-payload.ts`; `--dry-run` reports only).
This is a one-shot, **not** in `schema.sql` (which re-runs every hub boot).

### Auto-name (prefix + suffix)

The `name_prefix` is **server-computed and locked** on every POST/PATCH from
`(task_type, target_kind, target_id, payload, cron_expr)` via
`hub/src/scheduler/auto-name.ts` (mirrors `web/src/lib/task-name.ts` for the
live preview in the editor). The user can append a free-form `name_suffix`
in a separate editable field; the final stored `name` is
`<prefix> — <suffix>` (or just `<prefix>` if no suffix).

Examples of what the prefix renders to:

- `Continue Dev on finedesignz/kh-hub every 4h`
- `Skill /lint on supervisor-coolify-1 daily at 09:00`
- `Log Check on app-abc123 every 15m`

API contract: new clients send `name_suffix`; the legacy `name` field is
still accepted for back-compat and is treated as a suffix when present.
Existing rows have NULL prefix/suffix and keep the legacy `name` value
until the next edit — at which point the server recomputes both columns.

### Task types (Phase 11)

User-pickable roots (three only — see Phase 11 narrowing):

- **dev** — general development run (replaces legacy `prompt`/`skill`/`continue_dev`)
- **security** — security scan workflow (replaces `security_scan`)
- **log_check** — Coolify log analysis workflow
- **qc** — periodic QC-and-fix routine (auto-dev P4): 3-lens review → fix → verify

#### log_check app-uuid resolution (fix/sched-qc, 2026-07)

`senders/coolify.ts` resolves the Coolify app to query in this order:

1. `payload.application_uuid` / `payload.app_uuid`;
2. otherwise the task's session → `sessions.repo_key` → the per-user
   `coolify_app_repo` map (`getCoolifyAppByRepoKey`), the same resolution
   `GET /api/sessions/:id/coolify-app` uses.

If it's STILL unresolvable, the run finalizes **`skipped` / `no_application_uuid`**
— not `failed`. A task that simply isn't bound to a Coolify app is not a failure
(observed in prod: repo-bound log_check tasks reported as failing forever); this
is the same "no work" outcome as `no_errors_detected`. A missing `COOLIFY_TOKEN`
stays `failed` / `coolify_unconfigured` — that IS a real misconfiguration.

> **`skipped` does NOT suppress failure chains.** `post-run/dispatcher.ts` matches
> `on: 'failure'` against `failed | skipped | cancelled`, so a `skipped` run still
> fires `on:'failure'` post-run actions (as `no_errors_detected` already did). The
> change buys a truthful status, not chain suppression — changing the global
> matcher would regress every other subsystem and is deliberately not done.

Chained workflow step kinds (auto-created when a root is saved — PLAN.md decision #3):

- `dev_controller` → `dev_plan` → `dev_execute` → `dev_ship`
- `security_scan` → `security_triage` → `security_fix_or_issue`
- `log_pull` → `log_classify` → `log_triage`
- `qc_review` → `qc_fix` → `qc_verify`

#### QC routine (auto-dev P4)

The `qc` root runs a periodic quality loop. A bare `qc` root (or an explicit
`qc_review` step) renders the 3-lens review prompt (`prompts/qc/review.md`:
correctness, reuse/simplification, security) which emits a `<<FINDINGS>>` block
parsed by `hub/src/scheduler/qc-schema.ts` (`parseQcFindings`). Each finding
carries `severity`, `file:line`, `finding_type`, `root_cause`, `suggested_fix`.

**Findings → fix → verify → PR flow** (post-run router
`routeQcReviewDecision` in `post-run/dispatcher.ts`):

- **≥1 actionable finding** → chain `qc_fix` (smallest-diff fixes, tests in the
  same commit, on a `qc/...` branch — never pushed here). `qc_fix` chains
  `qc_verify` (its own generic chain edge).
- **zero findings** (or all filtered by idempotency) → finalize **clean**, no chain.
- `qc_verify` runs `bun run check-baseline`; if green it **opens a PR**
  (`gh pr create`) for human review and **never merges** — only the `dev` ship
  step may auto-merge. Red after 2 attempts → `Summary: BLOCKED`, no PR.

**Loop-safety guards (all airtight):**

- **No re-review on the same tick.** `qc_verify` is terminal
  (`nextStepInWorkflow('qc_verify') === null`) — it never chains `qc_review`.
  The NEXT scheduled tick re-reviews. Bounds the loop to one fix-batch per fire.
- **Finding-hash idempotency.** On `qc_verify` success the hub walks the
  `triggered_by_run_id` chain back to the originating `qc_review` snippet
  (`findQcReviewSnippetForRun`), parses the findings, and records each
  `sha256(repo|file|finding_type|top_line)` in `qc_finding_idempotency`
  (`recordVerifiedFinding`). `routeQcReviewDecision` skips any finding whose hash
  was verified within **24h** (`hasVerifiedFinding`), so the routine can't
  oscillate on a finding the agent can't actually resolve.
- **Cost cap non-bypassable.** qc steps route through `sendAgentTask` →
  `dispatch()` with `gates: [thresholdGate, dailyCostCapGate]` — no bypass.
- **`max_concurrent=1`** per qc routine (existing concurrency mechanism) so
  overlapping fires don't race the same tree.

Internal kind (NOT user-pickable; synthesized by Coolify webhook + classifier):

- **triage** — webhook-triggered Coolify deployment triage. Renders a structured
  prompt (see `hub/src/scheduler/triage-prompt.ts`), forces Claude to emit a
  `TriageResult` JSON (`error_type`, `severity`, `root_cause`, `suggested_fix`,
  `confidence`, `affected_files?`), and stores the validated JSON in
  `scheduled_task_runs.output_snippet`. On parse failure the run is marked
  `status='failed', error='triage_parse_error'`. **Wire-up status:** LIVE. The
  `triage` task_kind, prompt template, schema, and parse helper are shipped
  (`hub/src/scheduler/triage-schema.ts`, `triage-prompt.ts`), and
  webhook-to-session routing is real: `dispatchTriage`
  (`hub/src/api/coolify-webhook.ts`) storm-dedupes the deploy failure, probes
  routability, fetches the failing app's logs, and fires the `__internal_triage`
  task, which `senders/triage.ts` dispatches to a live local-agent session
  (repo-keyed first, else any online agent session; none ⇒ immediate
  `failed`/`no_target_available`). `dispatchTriageStub` survives only as a
  back-compat alias of `dispatchTriage` — it is NOT a stub.

### Target kinds

- **session** — single agent, identified by `target_id` (session id)
- **supervisor** — single supervisor by `target_id`
- **all_agents** — fan-out to every online agent for the user
- **all_supervisors** — fan-out to every online supervisor for the user

---

## Cron + timezone semantics

Cron expressions are 5-field (`m h dom mon dow`), parsed by
[croner](https://github.com/Hexagon/croner). Timezones are IANA names
validated by `Intl.DateTimeFormat`. The UI offers presets via
`compilePreset`:

| Preset                                  | Cron               |
|-----------------------------------------|--------------------|
| `{ kind: 'hourly' }`                    | `0 * * * *`        |
| `{ kind: 'daily', hh: 9, mm: 0 }`       | `0 9 * * *`        |
| `{ kind: 'every_n_minutes', n: 5 }`     | `*/5 * * * *`      |
| `{ kind: 'weekdays', hh: 8, mm: 0 }`    | `0 8 * * 1-5`      |
| `{ kind: 'custom', expr: '...' }`       | passthrough        |

The "next 3 runs" preview in the editor uses the same util as the hub —
both `hub/src/scheduler/cron.ts` and `web/src/lib/cron.ts` are kept
API-compatible.

---

## One-time tasks (`schedule_kind='once'`, milestone once)

A scheduled task fires **either** on a recurring cron (`schedule_kind='cron'`, the
default — `schedule_rules`/`cron_expr` evaluated) **or exactly once** at `run_at`
(`schedule_kind='once'`). Both are rows in the SAME `scheduled_tasks` table and
ride the SAME dispatch pipeline, gates, `finalizeRun`, post-run actions, and email
summary — there is **no parallel one-time queue**.

**Columns** (additive, idempotent, no backfill — every existing row stays
`schedule_kind='cron'` / `run_at` NULL):

| Column          | Meaning                                                        |
|-----------------|---------------------------------------------------------------|
| `schedule_kind` | `'cron'` (default) or `'once'`. CHECK-constrained.            |
| `run_at`        | The single fire time for a `once` row. NULL on every cron row. |

**Lifecycle of a `once` row:**

1. **Arm** — `registry.registerInternal` special-cases `schedule_kind='once'`:
   `run_at` in the future → a croner **Date** job fires it a single time; `run_at`
   already past → a `setTimeout(0)` fires it. **No cron rule is ever evaluated for
   a once row.** The `setTimeout(0)` is a **latency optimization ONLY** — it is not
   durable.
   **Durable source of truth: the once-due sweep** (`scheduler/once-due-sweep.ts`,
   boot-started `setInterval`, default 10s, `REMO_ONCE_SWEEP_INTERVAL_MS` /
   `REMO_ONCE_SWEEP_DISABLED`). Every tick it selects `schedule_kind='once' AND
   enabled=true AND run_at<=now` (`listDueOnceTasks`) and fires each via
   `dispatcher.fire`. Because a row stays `enabled=true` until a fire **claims** it,
   the sweep re-arms AND re-fires any due row whose `setTimeout` was lost — a
   process death before the callback, a throw inside the fire, or a swallowed
   `register()` error. `claimOnceTask` keeps the sweep and the `setTimeout`
   mutually exclusive: **exactly one dispatch, ever.** This is what closes the
   "accept-never-dispatch" silent-drop for the email→website work path.
2. **Fire (CLAIM-then-fire)** — `dispatcher.fire()` short-circuits
   `schedule_kind='once'`: it FIRST **claims** the row via `claimOnceTask` — a
   single conditional `UPDATE … SET enabled=false, next_fire_at=NULL, … WHERE
   id=$id AND schedule_kind='once' AND enabled=true RETURNING id`. It dispatches
   (`fireTask`, MANUAL so an offline target fails fast instead of grace-replaying)
   **only if the claim returned a row**. This closes a sub-second double-fire
   window at the source: a hub restart AFTER a dispatch but BEFORE the disable
   commit finds the row already `enabled=false`, so `listEnabledTasks` never
   re-arms it; a concurrent second fire loses the claim (0 rows) and no-ops; an
   errored claim fails closed (no dispatch). The in-flight run is untouched (it
   lives in `inFlightByRun` and finalizes independently of `enabled`).
   **Belt-and-braces:** `dispatchWork` is ALSO idempotent per `work_id` — if the
   `work_runs` row has advanced past `queued` it returns
   `skipped/already_dispatched` without re-running gates or re-sending, so a live
   client site can never be touched twice even if a re-fire slips through. Proven
   by `test/once-tasks.test.ts` (claim-lost dispatches nothing) +
   `test/once-work-idempotency.test.ts`.
   **A halt never uses the task up.** A claimed once task aimed at one session that the
   kill switch then refuses (at the gates, at promotion, at launch, or while parked for a
   session that never connected) is re-armed (`rearmOnceTask`) and its run finalizes as
   usual; the once-due sweep fires it again after release
   (`test/scheduler-agent-sender-halt.test.ts`).
   Owner stops and timeout interrupts keep separate prompt and reply cutoffs: a late
   interrupted reply cannot answer a person's newer prompt in the stop safety check.
   In-memory prompt cutoffs precede the safety lookup, rather than the later receipt write.
3. **Downstream is UNCHANGED** — the run row, `finalizeRun`, post-run actions, and
   the email summary are exactly what a cron task uses. `bun test
   test/once-tasks.test.ts` proves fire-once + no-re-arm + pipeline reuse.

**Create via REST:** `POST /api/scheduled-tasks` with
`{ schedule_kind: 'once', run_at: '<ISO 8601>', … }`. `run_at` is required and
`cron_expr`/`schedule_rules` are ignored for a once task. `withNext3` surfaces
`run_at` as the row's only "next run".

### `/api/ext` work + ask are one-time tasks (the unify)

`POST /api/ext/work` (inbound-email → repo agent) now **enqueues** each item as a
`schedule_kind='once'`, `task_type='work'` `scheduled_tasks` row — the unified
queue entry, Tasks-list appearance, and audit anchor — created with `run_at=now`
so it fires immediately. Its sender (`hub/src/scheduler/senders/work.ts`) is a
THIN adapter that reconstructs the input from `work_runs` + `payload` and calls the
**existing** `dispatchWork`; the work verify/publish machinery is untouched.

- **Two-lifecycle model (deliberate):** the `scheduled_task_run` records "the work
  item was ACCEPTED into the pipeline" (finalized on the dispatch outcome); the
  `work_runs` row is the TYPED TERMINAL result (`branch`/`hub_qc`/`published`/…),
  finalized by dispatchWork's poll-to-terminal flow. `GET /api/ext/work/:id` reads
  `work_runs`, which stays the source of truth for the outcome. The synthesized
  once row sets `email_summary=false` (work has its own result surface).
- **Shared-gate guarantee (the back-door closer):** the once row is created **only
  after** every trust check (`repo allowlist` → `site` → `sender`) passes at the
  route, so a forbidden repo/site/sender still `403`s with ZERO rows and ZERO
  spend — a one-time task can never reach a repo the allowlist forbids. At RUN
  time, `dispatchWork`'s own non-negotiable gate list (`dailyCostCapGate` ·
  `dailyTokenCapGate` · `governedAutomationPtyGate` (formerly humanOnlyPtyGate; flag REMO_GOVERNED_AUTOMATION_PTY, default OFF; external-ask/external-work are never PTY-eligible) · `workRateGate` ·
  `workRepoAllowlistGate`) runs again. **No scheduling path reaches a repo/site
  that direct dispatch couldn't.** Proven by `test/ext-work-containment.test.ts`
  (b) + `test/ext-work-gates.test.ts` + `test/once-work-sender.test.ts`.
- **`wait_ms` contract (async dispatch):** work now dispatches ASYNC (the once
  task fires via the `setTimeout(0)` + the durable once-due sweep), so `wait_ms` is
  a **best-effort latency convenience**, not a guarantee. The route polls
  `work_runs` until terminal or the window lapses; a non-terminal return
  (`queued`/`dispatched`/`verifying`) is a **DEFINED, POLLABLE** state — the
  once-due sweep guarantees the item is dispatched and the work-reaper guarantees
  it reaches terminal (unless the kill switch is holding it: then it stays `queued`
  until release) — so the caller simply polls `GET /api/ext/work/:work_id`
  until `status` is terminal. It is never a silent race / dropped item.
- **Enqueue failure is never a phantom queue entry:** if `createTaskV2` throws
  AFTER the `work_runs` row is inserted, the route finalizes that row `failed` and
  returns **502** (the caller retries) — never a 201/202 with a `queued` row that
  nothing drives. A `register()` failure is non-fatal: the once row is persisted,
  so the once-due sweep drives it on the next tick.
- **`/api/ext/ask` is NOT yet rerouted** (TODO in `ext.ts`): ask already rides the
  SAME shared dispatch pipeline + non-bypassable gates (`hub/src/ask/dispatch.ts`),
  so the caps/gate unification is already satisfied; only the queue-entry/Tasks-list
  unification remains. Work was rerouted first (higher value, higher risk).

---

## Schedule rules — active windows, end bounds, units (P1)

Structured `schedule_rules` (`hub/src/scheduler/schedule-rules.ts`, mirrored at
`web/src/lib/schedule-rules.ts`) are the user-facing schedule shape; each rule
is converted to a cron expression and registered as its own croner job. P1 adds
three additive, **backward-compatible** capabilities. A rule with only
`{interval, unit, start_at}` behaves exactly as before; no schema migration is
needed — bounds/window live inside the existing `schedule_rules` JSONB.

### Rule shape (after P1)

```ts
interface ScheduleRule {
  interval: number               // 1..999
  unit: 'minutes'|'hours'|'days'|'weeks'|'months'
  start_at: string               // ISO 8601

  active_window?: { from: "HH:MM"; to: "HH:MM" }   // 24h, task-local
  until?: string                 // ISO 8601 — stop firing at/after this instant
  max_runs?: number              // 1..100000 — stop after N TOTAL fires
  for?: { count: number; unit }  // convenience; normalized → `until` on write
}
```

### Units

| unit      | cron emitted                  | notes |
|-----------|-------------------------------|-------|
| `minutes` | `* * * * *` / `*/N * * * *`    | interval=1 → every minute; N → every N min from minute 0 |
| `hours`   | `MM * * * *` / `MM */N * * *`  | anchored on minute-of-hour of `start_at` |
| `days`    | `MM HH * * *` / `MM HH */N * *`| anchored on hh:mm |
| `weeks`   | `MM HH * * DOW`                | interval>1 registry-gated (cadence skip) |
| `months`  | `MM HH DOM * *`                | fires on `start_at` day-of-month every month; **interval>1 (every N months) is registry-gated** — `shouldSkipFire` skips off-months. DOM approximation: a `start_at` on the 29th–31st won't fire in shorter months (cron has no clamping). |

### Active window (`active_window`)

A fire is **skipped** when the current task-local wall-clock time is outside
`[from, to)` (inclusive start, exclusive end). Enforced per-rule in
`shouldSkipFire(rule, now, tz)` (the registry passes the task timezone).
**Overnight wrap** is supported: when `from > to` (e.g. `22:00`→`06:00`) the
window covers `22:00–23:59` AND `00:00–05:59`. `from === to` is rejected at
validation.

### End bounds (`until` / `max_runs` / `for`)

Bounds stop a task cleanly and **auto-disable** it:

- `until` — stop at/after an absolute instant.
- `max_runs` — stop after N **total** fires (any status: a skipped/quota-capped
  fire still consumes a slot; counted via `countFiresForTask` = `COUNT(*)` of
  `scheduled_task_runs` for the task), EXCEPT runs refused by the kill switch, the
  account's own cap or a spent turn counter (`status='skipped'`, `error` starting
  `automation_halted:`, `over_account_token_cap:` or `lifetime_inject_exhausted:`, or
  `account_cap_error`): nothing was attempted, so these can never exhaust a bounded task.
- `for: {count, unit}` — convenience, **normalized to `until = start_at +
  count*unit` at save time** (`normalizeRulesForStorage` in the API create/patch
  handlers). Storage only ever carries `until`; the editor re-derives the
  toggle from `until` on load.

Bounds are **task-scoped** and enforced in `dispatcher.fire()` (the cron entry
point) — NOT in `shouldSkipFire`. When `boundReason(rules, now, totalFires)`
returns a reason, `fire()` calls `disableTaskWithReason(taskId, reason)`
(`enabled=false` + `payload.completed_reason`/`completed_at`), unregisters the
croner jobs, and skips the fire (no run row). Manual `run-now` and chained runs
go through `runNow`, which **intentionally bypasses bounds**. Reasons:
`bound_until`, `bound_max_runs`.

---

## Web UI

### Tasks page — single page, no sub-tabs

`web/src/pages/TasksPage.tsx` is a **single page** (the old `Upcoming | Activity
| Schedule` sub-tabs are gone). Its body is the grouped task CRUD list
(`web/src/pages/tasks/ScheduleTab.tsx`):

- **Upcoming** folded into a **"Next run" sort** + an **Upcoming filter** on the
  toolbar. The `GET /api/tasks/upcoming` endpoint is preserved.
- **`+ New Task ▾`** split button → "Blank task" + the GSD template cards.
  Picking a template pre-fills `ScheduleEditor` (prompt/task_type/cadence/
  post-run defaults + a "GSD: …" provenance badge).
- `buildTopNav` is called **without** `subTabs`, so the Tasks nav item is a
  single target and the PR #252 mobile top-bar dropdown collapses.
- Legacy `?tab=` deep links: `#/tasks?tab=activity` → `#/activity`;
  `#/schedules` and other `?tab=` params → canonical `#/tasks`
  (`canonicalizeHash` in `web/src/App.tsx`). Guard: `web/test/tasks-redesign.test.ts`.

### Activity — PARKED at `#/activity` (do NOT delete)

Activity was removed from the Tasks sub-tabs but is **not deleted**. The
`ActivityTab` component (`web/src/pages/tasks/ActivityTab.tsx`) + the
`GET /api/tasks/activity` endpoint are unchanged, now rendered standalone at the
parked route `#/activity` (`web/src/pages/ActivityPage.tsx`, no nav item yet).
This is the **seed for a future global activity log** (all activity, not just
scheduled-task runs); the data source will widen later. A "moving soon" note on
the Tasks page links to it. **Do not delete** — it is intentionally parked.

### Cron builder (`web/src/components/CronBuilder.tsx`)

The editor no longer exposes a raw cron text input. `CronBuilder` is a
dropdown-driven composer with 8 modes:

| Mode              | Output                                          |
|-------------------|-------------------------------------------------|
| Every N minutes   | `*/N * * * *`                                   |
| Every N hours     | `0 */N * * *`                                   |
| Every N days      | `0 H * * *` (day-step folded into daily preset) |
| Every N months    | `0 H 1 */N *`                                   |
| Daily             | `M H * * *`                                     |
| Weekly            | `M H * * DOW,DOW,...` (multi-select chips)      |
| Monthly           | `M H D * *`; **`D = "Last day"`** maps to `L`   |
| Custom (5-field)  | Passthrough; validated via `cron.ts`            |

A common-presets quick row sits above the mode picker (hourly, every 15
min, weekdays 9am, etc.). Below the controls the builder shows a
read-only cron string, a plain-English summary from
`humanizeCron(expr)`, and the next-3-runs preview rendered in the task's
selected timezone.

`humanizeCron` (`web/src/lib/cron-humanize.ts`) is shared with the list
row, so "Every week on Mon, Wed, Fri at 09:30" appears in both surfaces.
Unrecognized custom expressions fall back to the raw cron string.

### Schedules list (`web/src/components/SchedulesPage.tsx`)

Toolbar above the list:

- **Search-by-name** — substring match on `task.name`
- **Status segmented control** — `All | Enabled | Disabled`
- **Task-type dropdown** — `All | prompt | skill | security_scan | log_check | continue_dev`

Filters are client-side and AND-combined.

Each row carries last-run metrics from the list endpoint:

```
<task name>                  Every weekday at 09:00 (PDT)
<status> · $0.0034 · 12.3s   Next: May 25, 9:30 AM PDT · Fired 4m ago
```

- Cost/duration chips render with `formatCostUsd` / `formatDuration`
  from `web/src/lib/format.ts`.
- `Next:` is rendered in the task's own timezone with the short TZ
  abbreviation.
- `Fired Xm ago` appears via `formatRelativeAgo` when `last_fire_at` is
  set on the task.

### Runs drawer (`web/src/components/ScheduleRunsDrawer.tsx`)

Status filter chips with live counts:
`All | Success | Failure | Skipped | Running | Cancelled`. Filter is
client-side over the currently loaded window.

A summary stats banner sits above the run list and shows:

- Total runs (in the loaded window)
- Success rate (`success / total`, as a percentage)
- Total cost in USD
- Average duration in ms

### Scheduled-run badge in chat

When a scheduled task fires against an agent, the user message persisted
to chat history is unchanged in shape:

```
[scheduled: <task name>]

<original prompt>
```

In the web UI, `parseScheduledPrefix` (`web/src/lib/scheduled-message.ts`)
splits that prefix off and renders it as a styled indigo pill —
`Scheduled: <task name>` — above the prompt body inside the message
bubble (`web/src/components/MessageBubble.tsx`). The prefix never appears
inline as plain text.

---

## Catch-up on boot

On hub start, `scheduler/catchup.runOnce()` walks each enabled task and
collects every fire that would have happened between its `last_fire_at`
(or `created_at` if never fired) and now, capped at 100.

- **`catchup_policy = 'skip'`** — every missed slot inserts a
  `scheduled_task_runs` row with `status='skipped', error='catchup'`. No
  dispatch. Use this for log-checks or anything where late firing is noise.
- **`catchup_policy = 'run_once'`** — every missed slot except the most
  recent inserts a `skipped(catchup)` row; the most recent missed slot is
  dispatched normally via `runNow`. Use this for "I want the work done as
  soon as I'm back online."

The cap exists so a hub that was offline for weeks doesn't queue thousands
of fires.

---

## Stale-run reaper (fix/sched-qc, 2026-07)

`hub/src/scheduler/run-reaper.ts` — boot-started sweep (registered in
`hub/src/index.ts` next to the ghost reaper), mirroring
`hub/src/ws/ghost-reaper.ts` / `hub/src/orchestrator/stale-lock-reaper.ts`.

**Bug it fixes:** a run dispatched to a session whose CLI turn never completes is
inserted `pending` and nothing ever finalizes it — prod had `scheduled_task_runs`
rows pending since 2026-07-08, so post-run actions and the email summary never
fired and the task looked perpetually in-flight.

Every `REMO_RUN_REAPER_INTERVAL_MS` (default 5min) the sweep finalizes any run
`status='pending'` older than `REMO_RUN_MAX_MS` (default 6h, measured from
`started_at` falling back to `scheduled_for`) as **`failed` / `run_timeout`**
through the shared `finalizeRun`, so post-run actions + the email summary behave
exactly as for any other failure. `REMO_RUN_REAPER_DISABLED` (`1|true|yes|on`)
makes it a no-op.

**No double-finalize (both directions).** The reaper calls
`finalizeRun(..., { only_if_active: true })`, which threads `onlyIfActive` into
`updateRunStatus` → `UPDATE … WHERE id = $1 AND status IN ('pending','in_flight')`.
The two finalizers that can complete *after* a reap pass the SAME guard —
TEAB's poll-to-terminal loop (`senders/teab.ts` `finalizeTeabPoll`) and the agent
sender's reply path (`senders/agent.ts` `onFinalize`, for a CLI reply landing after
`REMO_RUN_MAX_MS`). Whoever writes second finds the row already terminal, gets no
row back, skips the broadcast + post-run fan-out, and returns. Short-lived
finalizers (triage, which has its own sub-minute timeout, and the sender-side
early-exit paths) can't outlive a 6h reap window and are left first-write-wins.

---

## fix/sched-failures (2026-07-12) — three live prod failure modes

**1. `security` root → `empty_content`.** `senders/agent.ts` `buildContent()` gave
`dev` → the controller template and `qc` → the QC review template, but the
`security` workflow ROOT had no fallback: with no custom prompt it fell through to
`''` and the run failed instantly (`finalizeRun(..., 'failed', 'empty_content')`).
A bare `security` root now renders step 1 of the security chain
(`scheduler/prompts/security/scan.md`), exactly as `dev`/`qc` render theirs. A
custom `payload.prompt` / `task.prompt` still wins, and the chained
`security_scan` step keeps its `/security-review` shortcut.

**2. `triage_timeout` (SUPERSEDED — the waiter is gone).** The supervisor-picked
triage waiter was first given a longer ceiling (`REMO_TRIAGE_TIMEOUT_MS`, 15min);
fix/sched-triage-routing then deleted the whole supervisor-spawn path, because it
could never complete: the waiter was keyed by the SUPERVISOR RUN id while the only
reader (`ws/agent.ts` assistant_message) looks it up by SESSION id, and the spawn
passed `repo_path = git_repository` (a GitHub slug, not a local worktree path).
Prod: 31/32 triage runs `failed/triage_timeout` at ~878s, `session_id` NULL on all.
Triage is now LOCAL-AGENT ONLY (repo-keyed session first, else any online agent
session) and finalizes `failed`/`no_target_available` immediately when none is
online. `REMO_TRIAGE_TIMEOUT_MS` no longer exists.

**3. Double run row per fire (the source of the `run_timeout` rows).** When a
scheduled session target was OFFLINE, the agent sender launched the session and
let `dispatch()` park the run in the grace buffer — but the parked `replay` thunk
called `runNow(task.id)`, which fired the task afresh and **inserted a SECOND
`scheduled_task_runs` row**. Nothing finalizes a parked row on drain (`onParkExpire`
only fires on TTL lapse), so the ORIGINAL row sat `pending` until the 6h stale-run
reaper marked it `failed`/`run_timeout`. Prod showed exactly this: one `pending` +
one `success` row per fire (e.g. the Nightly GitHub sync task) plus 14
`run_timeout` rows. The replay thunk now re-enters `sendAgentTask(task, ctx)` with
the SAME `ctx` — `RunStore.open()` returns `ctx.runId` and inserts nothing — so one
fire produces exactly one run row. (This mirrors what the supervisor-target grace
branch in `dispatcher.ts` already did explicitly, which is why only the session
path leaked.)

**Ceiling coupling with TEAB.** `REMO_TEAB_MAX_RUN_MS` (default 6h) and
`REMO_RUN_MAX_MS` (default 6h) are the same by default, so a naive sweep would
reap a legitimately-running TEAB build out from under its own poller. The reaper
therefore uses a **per-row ceiling**: a run whose task is `task_type='teab'` is
only reaped once it exceeds `max(REMO_RUN_MAX_MS, REMO_TEAB_MAX_RUN_MS)` (the
loader joins `scheduled_tasks` for `task_type`). TEAB's own deadline tick fires at
`REMO_TEAB_MAX_RUN_MS` and finalizes `teab_run_timeout` first; the reaper is only
the backstop if that poller is gone (e.g. hub restart). Raising
`REMO_TEAB_MAX_RUN_MS` above `REMO_RUN_MAX_MS` automatically raises the reaper's
teab ceiling with it — no second knob to keep in sync.

---

## Shared working trees (MSESS-08)

The agent and triage senders both carry `sharedTreeGate` right after the kill switch, so a
scheduled run never writes in a checkout that another session is also using. The run finalizes
`skipped` (no message is sent) with one of these errors:

- `shared_tree`: the target session was created as an additional session on an occupied
  directory, or another live session works in the same directory on the same machine and at
  least one of the two is an additional session.
- `shared_tree_check_failed`: the check could not run (database error). It fails closed; the
  hub log has the cause under `[shared-tree]`.

The check runs again when a queued run is promoted. A primary session is eligible again as soon
as the additional sessions in its directory have ended; a session created as a sharer never is.
As with every `skipped` run, `on:'failure'` post-run actions still match. The gate order is pinned
in `hub/test/scheduler.test.ts`. Rules: [github-session-keying.md](github-session-keying.md).

---

## Daily cost cap

Each user has `users.daily_cost_cap_usd` (default 10.0000). On every fire,
the dispatcher delegates to the shared `isOverCostCap(userId, timezone)` in
`hub/src/dispatch/gates.ts` (single source of truth) and compares against the cap.

- **P3a (2026-05): the cap counts REAL accumulated token cost.** It now sums
  `token_usage.cost_usd` for TODAY (the user's tz) via `getTodayTokenCostUsd`,
  the SAME tz-day boundary `GET /api/usage/cost` "today" uses. That ledger
  captures EVERY turn emitting a `usage_event` over `/ws/agent` — interactive
  chat, Telegram, webhooks **and** scheduled runs. So **manual / interactive
  chat IS now capped**, not just scheduled runs (the old behaviour summed only
  `scheduled_task_runs.cost_usd`). Single source = `token_usage`; the gate does
  NOT also add `scheduled_task_runs.cost_usd`, so scheduled-run cost is **not
  double-counted** (it's already in `token_usage`).
- **Timing:** the cap is checked BEFORE a turn dispatches, but a turn's cost is
  only known AFTER it completes (`usage_event` is post-turn). The turn that
  crosses the cap is allowed to start; the NEXT dispatch is blocked once
  accumulated cost `>= cap`. We do not pre-estimate the pending turn.
- If `spent >= cap`, the dispatcher inserts ONE run row with
  `status='skipped', error='daily_cost_cap'` and emits
  `scheduled_run_finished` immediately. No agent message is sent. (Interactive /
  Telegram blocks surface `over_daily_cost_cap:$<spent>>=$<cap>` via the gate.)
- A boundary value of exactly `cap` is considered over (>=, not >).
- Cap `<= 0` disables enforcement (documented escape hatch). The
  `daily_cost_cap_usd` column is NOT NULL DEFAULT 10, so a null cap coalesces to
  the legacy $10 default (still capped).

The UI surfaces today's spend at `GET /api/profile/cost-today` and lets the
user adjust their cap on the Settings → Account tab.

---

## Per-run cost attribution (`scheduled_task_runs.cost_usd`)

`scheduled_task_runs.cost_usd` is populated at finalize time via
`accrueRunCost` (`hub/src/scheduler/dispatcher.ts`), fixing a gap where the
column was NULL on every historical row (fix/run-cost-attribution, 2026-08):
no `finalizeRun` caller ever supplied `fields.cost_usd`, and real per-turn
cost was known only from the supervisor's `usage_event` WS messages, recorded
into `token_usage` keyed by `sessionId` with no linkage back to the run row —
so per-run spend was only reconstructable by an unreliable timestamp-proximity
join.

- Each in-flight `RunContext` (the dispatcher's own `inFlightByRun` map) now
  carries a `costUsd` accrual, seeded to 0 by `trackRun`.
- `hub/src/ws/agent.ts`'s `usage_event` handler calls
  `accrueRunCost(ws.data.sessionId, costUsd)` with the SAME cost value
  (SDK `total_cost_usd` when `cost_source='sdk'`, else the `pricing.ts`
  estimate) it hands to `recordTokenUsage` for the `token_usage` ledger —
  this only changes WHERE that number is also recorded, so a run's `cost_usd`
  and the daily cap total can never drift or double-count.
- `accrueRunCost` sums onto every in-flight run whose `target.sessionId`
  matches, so a multi-turn/tool-use exchange (multiple `usage_event`s before
  the final `assistant_message`) is summed correctly, and cost never leaks
  onto a concurrent run on a different session.
- `finalizeRun` defaults `fields.cost_usd` to the run's accrual when the
  caller doesn't pass one explicitly (no sender does today). A run with no
  accrual — a non-LLM sender like `coolify`/`teab`/`supervisor` command runs
  that never produce a CLI turn — correctly finalizes with `cost_usd=null`,
  not a misleading `0`.
- Covered by `hub/test/run-cost-attribution.test.ts`.

---

## Per-session queue (Round-2: shared dispatch pipeline)

A single agent session admits at most one in-flight scheduled run plus one
waiter. The 3rd enqueue while a slot is still busy is **dropped** (finalized
`skipped(session_busy)`). As of the Round-2 migration, this queue lives in the
shared `hub/src/dispatch/` pipeline (`dispatch()` + `onSessionReply()`), not in
the scheduler's own module: the agent sender (`senders/agent.ts`) is a thin
adapter that calls `dispatch(req, deps)`.

**Promotion** is now driven by the agent's `assistant_message`, not the
`thinking → idle` status transition. When the in-flight run's reply lands, the
agent ws branch calls `dispatch.onSessionReply(sessionId, content)` →
`RunStore.onFinalize` (→ `finalizeRun(success)`, which fires the post-run
pipeline) → the pipeline promotes the queued waiter and **re-dispatches it
through the full gate list again** (kill switch, shared tree, threshold, cost cap,
token cap, lifetime counter). A user
who crossed the cost cap while queued is therefore skipped on promotion (IR-2) —
this replaces the legacy `session-queue.setOnPromote` + `onSessionIdleAndPromote`
seam (now dead; `dispatcher.init()` is a retained no-op).

This caps notification spam and prevents pile-ups when a long task overruns
its cadence.

---

## Agent sender — summary directive

`hub/src/scheduler/senders/agent.ts` sends two distinct strings:

1. **Stored** in `messages` (chat history) — unchanged shape:
   `"[scheduled: <task name>]\n\n<prompt>"`. The UI strips the prefix
   into the indigo `Scheduled:` pill.
2. **Sent to Claude's stdin** — the stored content plus a trailing
   directive:

   > When finished, end your response with a single line starting with
   > `Summary:` describing in 1-2 sentences what you accomplished or
   > any blocker.

This forces every scheduled run to end with a one-line summary that the
runs drawer, output snippet, and template variables can quote without
parsing the whole assistant turn. Only the **sent** content carries the
directive — chat history stays clean.

Round-2 note: the directive + the Phase-11 `## RUNTIME CONTEXT` block are now
applied inside the dispatch adapter's `send` thunk (`senders/agent.ts`), so they
ride only on the `user_message` frame put on the agent socket. The
`runtime_context_snapshot` persisted on `scheduled_task_runs` and the stored
`messages` content are unchanged — neither carries the directive (Phase 11
invariant: the snapshot lives on the run row, never in `messages`).

---

## Offline grace (Round-2: shared grace buffer)

Offline parking now uses the shared `hub/src/dispatch/grace.ts`
`getGraceBuffer()` (the standalone `scheduler/grace.ts` was deleted):

- **Session targets** (`session` / `all_agents`): the dispatcher no longer
  pre-checks `online` — the run falls through to the agent sender. When the
  session runner is offline the sender now **auto-launches the session** before
  parking (see *Offline-session autostart* below). On agent reconnect,
  `getGraceBuffer().drain(sessionId)` re-runs the parked `replay` thunk
  (`runNow(task.id)`) so the freshly-launched runner receives the prompt and the
  user sees the run execute live. TTL lapse (10 min) fires `onParkExpire` →
  `skipped(target_offline)`.
- **Supervisor targets** (`supervisor` / `all_supervisors`): the dispatcher
  keeps its offline pre-check + concurrency gate, but registers the offline
  replay in the same shared buffer keyed by `supervisorId` (replay = mark old
  row `replayed_on_reconnect` + `runNow`). Drained on supervisor reconnect.

The shared buffer's 60-second sweep marks any entry past its 10-minute TTL via
the registered `onExpire` side-effect (legacy parity).

### Offline-session autostart (Phase 14)

Previously an offline **session** target wasted every scheduled run: it parked in
grace and, if the runner never reconnected on its own, expired as
`skipped/target_offline`. A 4-hour task pointed at a session the user wasn't
actively running would log 0 successes.

Now `senders/agent.ts` proactively **launches** the session when its host
(supervisor) is online, via the shared, gate-respecting
`launchSessionForUser({ userId, sessionId })` (`hub/src/telegram/launch.ts`) — the
SAME path the Telegram `/doctor` autoheal uses. Concurrency (`reserveSessionSlot`)
and the cost-cap gate stay enforced; no parallel `session.start` path is minted.
Flow when `getChannel(sessionId) == null`:

| Launch outcome | Run result |
|---|---|
| `ok` (session.start fired) | fall through to `dispatch()` → parked in grace; launched runner connects → drain → `runNow` → delivered live. **Not** `target_offline`. |
| already pending (`launch_pending`) | `skipped/launch_pending` — dedup: one launch + one grace entry per session (a 4h task that keeps finding the session offline does not stack `session.start` calls or double-deliver). |
| `at_capacity` | `skipped/at_capacity` (informative, not `target_offline`). |
| `no_online_supervisor` (host truly offline) | unchanged: scheduled runs fall through to grace park → TTL lapse `skipped/target_offline`; **manual** runs fail fast `target_offline`. |
| `supervisor_ambiguous` / `no_project_dir` / `session_not_found` / `send_failed` / `internal_error` | `skipped/<reason>`. |

**Dedup** keys off the grace buffer: a live pending entry for the `sessionId`
means a launch is already in flight, so the next fire skips the duplicate
`session.start`. **Manual ("run now")** also launches; only when the host itself
is offline does it keep the immediate fail-fast `target_offline` feedback.

---

## Post-run actions

After a run finalizes (`status` in `success | failed | skipped | cancelled`),
the dispatcher iterates `task.post_run_actions` and fires every action
whose `on` condition matches. Each action has an optional `delay_seconds`
(setTimeout, tracked for shutdown cancellation).

### Action types

| `type`              | `config`                                          | Notes                                           |
|---------------------|---------------------------------------------------|-------------------------------------------------|
| `chain_task`        | `{ task_id }`                                     | Triggers `dispatcher.runNow` on the target task |
| `notify_email`      | `{ to?, subject, body }`                          | POSTs to emails4agents; `to` defaults to user   |
| `notify_telegram`   | `{ body }`                                        | Sends via the user's Telegram integration       |
| `notify_web_push`   | `{ title?, body }`                                | Broadcasts to subscribed browsers via WS        |
| `webhook`           | `{ url }`                                         | POST JSON with `X-Remo-Signature: sha256=...`   |
| `github_issue`      | `{ repo_full_name, labels?, assignees? }`         | Creates a GitHub issue from a `triage` run result; gateway-pair creds |

### Default run-summary email (opt-out)

Every **root** run (`chainDepth === 0`) emails the task **owner** a run summary
by default — on success *and* failure — even when the task configures no
post-run actions of its own. The dispatcher synthesizes an in-memory
`notify_email` action (`buildDefaultEmailActions` in `post-run/dispatcher.ts`,
`on: 'always'`, `to` omitted → resolves to the owner's account email) and folds
it into the fired set before the "no actions → return" guard.

Eligibility (ALL must hold):

- `chainDepth === 0` — internal chain / controller / QC-fix / verify steps
  (`chainDepth > 0`) never synthesize one.
- `email_summary !== false` — the per-task opt-out column
  (`scheduled_tasks.email_summary BOOLEAN NOT NULL DEFAULT true`; `PATCH
  /api/scheduled-tasks/:id` accepts `email_summary`). Existing rows default on.
- The task has **no** `notify_email` action of its own — a user-configured email
  is respected and never duplicated.

The fan-out aggregate path also fires through the same seam at `chainDepth 0`, so
exactly **one** default email is sent per finalized parent fire. Other
notification types (`notify_telegram`, `notify_web_push`, `webhook`) remain
opt-in — only email is default-on. Actual delivery still requires the `E4A_*`
env (`E4A_API_KEY` + `E4A_INBOX_ID`); unset → the send is logged and skipped.

### `on` conditions

- `success` — run status is exactly `success`
- `failure` — run status is `failed`, `skipped`, or `cancelled`
- `always` — fires regardless of outcome
- `cost_exceeded` — only matches `error === 'daily_cost_cap'`

### Template variables

Subject/body/payload fields support `{{var}}` substitution. The email
variant HTML-escapes substituted values; webhook payloads ship raw.

Available variables: `task_name`, `task_id`, `status`, `error`,
`output_snippet`, `cost_usd`, `duration_ms`, `run_url`, `user_id`,
`chain_depth`, and (for fan-out parents) `aggregate_total`,
`aggregate_successes`, `aggregate_failures`.

### Chain depth cap

`MAX_CHAIN_DEPTH = 5`. A 6th-level chained `runNow` finalizes the run as
`failed(chain_depth_exceeded)` and does not dispatch further actions. The
REST router also rejects chain cycles at write time
(`detectChainCycles` returns `{ ok: false, cycle: [...] }` → 400 with
`{ error: 'chain_cycle', path: [...] }`).

### Fan-out aggregator

For `target_kind` in `all_agents` / `all_supervisors`, the dispatcher
creates N child runs but only fires post-run actions ONCE per parent fire,
via `scheduler/post-run/aggregator.ts`:

- Register a bucket on dispatch with `expectedCount = targets.length`.
- Each child finalize calls `aggregator.report(parentFireId, ...)`.
- When `results.length === expected` (or 5-min timeout elapses) the
  aggregator computes `aggregateStatus` (success iff all succeeded; failed
  otherwise) and calls `fireWithContext` once.
- Aggregate counts surface in template vars
  (`aggregate_total/successes/failures`).
- Buckets are in-memory only — hub restart drops any in-flight aggregates
  (documented limitation; restart sweeper sends nothing).

---

## Auto-dev: propose-to-chat + HITL (P3)

When the dev controller (`dev`/`dev_controller`, see Phase 11 + auto-dev P2)
emits `action=propose` — there is no plan AND no clear goal — the post-run
router does NOT chain. Instead it **surfaces the roadmap to chat** and waits for
a human. `propose` NEVER auto-builds.

Flow (`hub/src/scheduler/post-run/propose-notify.ts`):

1. **Surface** — `surfaceProposal()` parses the decision's `roadmap` (the
   controller template emits `" | "`-separated features on one line), formats a
   numbered, actionable message ("Routine X has no plan or goal and proposes: …
   Reply with the number(s) or text to approve"), and sends it via the existing
   `notify_email` + `notify_telegram` post-run senders (synthesized in-memory
   actions — nothing persisted to `post_run_actions`).
2. **Throttle/dedupe** — reuses `notifications_sent` with
   `kind='propose_roadmap'`, `dedupe_key = <taskId>:<sha256(roadmap)[:16]>`,
   TTL `PROPOSE_TTL_SECONDS` (6h). A routine that keeps ticking `propose` with
   the same roadmap notifies once per window; a changed roadmap re-notifies.
3. **Pending state** — the proposal (`{roadmap, items, run_id, proposed_at}`) is
   persisted under the task's `payload.pending_proposal` (JSONB; **no new
   table**). The #214 `prompt`/`payload.prompt` mirror is left untouched.
4. **HITL capture** — an inbound chat reply (`captureApprovalReply`, called from
   the Telegram webhook before `dispatchToSession`) that is an unambiguous
   numeric selection ("1", "1, 3") writes the chosen item(s) into the routine's
   `payload.notes` and clears `pending_proposal`. `requireSelection` keeps
   unrelated chat from being hijacked; free-form replies fall through to a normal
   session dispatch.
5. **Loop close** — `buildRuntimeContext` surfaces `payload.notes` as `user_goal`
   in the `## RUNTIME CONTEXT` block. The NEXT controller tick now sees a stated
   goal and chooses `plan` (per the controller decision tree) instead of
   `propose`.

DB: `notifications_sent` CHECK constraint gains `'propose_roadmap'` (idempotent
ALTER, re-runs every boot). DAL helpers: `setPendingProposal`,
`findPendingProposalTasksForUser`, `captureProposalNotes` in
`hub/src/db/scheduled-tasks-dal.ts`.

Tests: `hub/test/propose-notify.test.ts` (parse/format/resolve, throttle/dedupe,
capture), `hub/test/dev-controller-routing.test.ts` (propose → surface, no chain;
non-propose → no surface).

---

## Scheduled-task failure heal source (flag `REMO_HEAL_UNIFIED`)

With `REMO_HEAL_UNIFIED` ON (default OFF), a failed scheduled-task run can be routed to the session
bound to the task's repo through `routeHeal` (`docs/self-heal-routing.md`). The hook is in
`finalizeRun` (`hub/src/scheduler/dispatcher.ts`), for `failed` outcomes only, between the task load
and the post-run (notification) processing; an error in the hook resolves to "hook off" and the
legacy path continues. `healFailedScheduledRun` (`hub/src/heal/sources/scheduled-task.ts`) builds an
event only when ALL hold:

- the transition is a real `failed` (not `skipped`, `skipped_quota`, `cancelled`, and not an
  `only_if_active` no-op) and the failure is not `run_timeout` (reaper-finalized runs are excluded);
- the task is non-internal: the `scheduled_tasks.is_internal` column (additive, set true by the
  `ensureInternal*Task` inserts, never backfilled) or the legacy `__internal_` name prefix marks it
  internal, and a missing task row counts as internal (fail closed). `__internal_*` rows stay
  `enabled=false` by design;
- neither the trigger nor the metadata run is heal-derived (provenance probe against `heal_events`;
  a probe error means no event), so a failed child heal run cannot create another heal event;
- the task's session resolves to a non-rootless canonical repo;
- the per-task daily count is below `REMO_HEAL_MAX_PER_TASK_DAY` (default 3).

Notification owner: when the heal path claims the owner notification (`no_routable_session`), the
default failure email is suppressed for that run (`suppressDefaultFailureEmail`) so exactly one
notice goes out. A `refused` or `failed` heal outcome sends the heal notice and still lets the
default email go. With the flag OFF, `finalizeRun` and the default failure email behave as before.

---

## Coolify webhook ingress (Phase 06)

Public webhook endpoint that turns Coolify deployment events into
`scheduled_task_runs` rows with deployment metadata. Failed deployments
queue a `triage` run (routing wire-up pending — see status note in
"Task types → triage" above); succeeded / in-progress events insert a
metadata row only (no LLM spend).

- **Endpoint:** `POST /api/coolify/webhook/:user_id` (public — auth is
  per-user HMAC, not JWT)
- **Module:** `hub/src/api/coolify-webhook.ts`
- **Required headers:**
  - `X-Coolify-Signature: sha256=<hex>` — HMAC-SHA256 over
    `${X-Coolify-Timestamp}.${rawBody}`, constant-time compared
  - `X-Coolify-Timestamp: <unix-seconds>` — rejected if skew > 5 minutes
- **Secret management:** per-user secret in `users.coolify_webhook_secret`.
  Rotated via `POST /api/account/coolify-webhook-secret/rotate` (JWT
  authed); status fetched via `GET /api/account/coolify-webhook-secret`
  (returns existence + last rotated, never the secret itself).
- **Persisted deployment metadata** (new nullable columns on
  `scheduled_task_runs`):
  - `deployment_uuid TEXT`
  - `application_uuid TEXT`
  - `git_repository TEXT`
  - `commit_sha TEXT`
- **Event mapping:**
  - `deployment.failed` → row inserted with metadata, then `dispatchTriage`
    fires the `__internal_triage` task for a live agent session (storm-deduped,
    with the app's log tail attached)
  - `deployment.succeeded` / `deployment.in_progress` → metadata-only row,
    `status='success'`, no spend
- **Response:** `202 { ok: true, run_id }`

See [coolify-webhook-migration.md](./coolify-webhook-migration.md) for the
end-to-end migration plan from `coolify-ai-monitor` and full setup steps.

---

## Log classifier (Phase 06 — pending wire-up)

`hub/src/scheduler/log-classifier.ts` is the planned 16-pattern regex gate
that runs over `log_check` output BEFORE any LLM spend. If `hasErrors ===
false`, the dispatcher finalizes the run as `status='success',
output_snippet='[no errors detected]'` and **skips post-run actions
entirely** to preserve the daily cost cap. Triage runs (from the webhook)
bypass the classifier — they're already known-failed.

**Status:** Phase 06 plans 002 (`log-classifier.ts`) and 003
(coolify-sender wire-up) have **not yet shipped** to this branch. The
patterns and severity tags are spec'd in
`.planning/phases/06-self-heal-absorb/06-CONTEXT.md`; when the module
lands, this section gets the file path + the final pattern set and the
"When adding a new task type..." paragraph below stays accurate.

---

## GitHub-issue post-run action (Phase 06)

`github_issue` is a new `post_run_actions` type that creates a GitHub
issue from a `triage` run result.

- **Module:** `hub/src/scheduler/post-run/github-issue.ts`
- **Config (per scheduled task):**
  ```ts
  {
    type: 'github_issue',
    on: 'failure' | 'always' | ...,
    config: {
      repo_full_name: 'owner/repo',
      labels?: string[],
      assignees?: string[],
    }
  }
  ```
- **Credentials:** loaded from the gateway pair
  (`GET {GATEWAY_URL}/api/credentials/service/github` → `{ token }`),
  with `FALLBACK_GATEWAY_URL` used if the primary fails. There is **no
  `GITHUB_TOKEN` env var on the hub** — per global rule #19 / the MCP
  server auth architecture, third-party creds live in the gateway only.
- **Idempotency:** `sha256(repo|application_uuid|deployment_uuid)`. The
  `github_issue_idempotency` table records each issued hash with a
  24-hour window — duplicate hashes inside that window are skipped (no
  duplicate issues for the same failed deployment).
- **Issue body:** rendered via `post-run/template.ts` using `TriageResult`
  fields as template vars (`{{error_type}}`, `{{severity}}`,
  `{{root_cause}}`, `{{suggested_fix}}`, `{{confidence}}`, plus the
  standard run vars).
- **Severity → label:** `severity:high`, `severity:critical`, etc. are
  added on top of the user-supplied `labels`.
- **Failure mode:** Octokit errors are logged only — they never fail the
  parent run.

---

## Task QC (PTYCAP Phase 8)

A periodic, config-only auditor of the user's own scheduled tasks. It is a system-owned
`scheduled_tasks` row (`task_type='task_qc'`, one per user) fired by the normal cron registry, but
the work is **deterministic hub code**: `hub/src/task-qc/*` plus `hub/src/scheduler/senders/task-qc.ts`.
No model, no session, no `dispatch()`, no PTY, no dev loop; a pass spends **zero model tokens**
(a closed import allowlist, `task-qc-no-llm-guard.test.ts`, enforces it). Source of truth for the
design: `.planning/phases/PTYCAP-08-task-qc/08-CONTEXT.md` and `GATES/verdict.md`.

**Off by default.** With `REMO_TASK_QC_ENABLED` unset the boot seed makes zero database calls, a
left-behind `task_qc` row is never registered or caught up, and nothing is emailed.

A cap-hit can also trigger one bounded pass of this engine scoped to the cause (PTYCAP Phase 9, flag `REMO_CAP_QC_ENABLED`, default OFF): see [cap-hit-qc.md](cap-hit-qc.md).

### Audit set and the six detectors

The audit set is the user's non-internal tasks (never `task_qc` rows, never `__internal_*` anchors,
never orchestrator rows). Detectors are pure functions over plain row objects (real columns:
`next_fire_at`/`last_fire_at`, `COALESCE(cron_expr, cron_expression)`, `timezone`,
`scheduled_task_runs.status/error/finished_at`):

| Detector | Fires when |
|---|---|
| `FAILING` | the last N terminal runs all failed (`REMO_TASK_QC_FAIL_STREAK`, default 3); `high` severity at 10x N or a streak filling the history window |
| `SKIP_FOREVER` | the last N runs are all `skipped`/`skipped_quota` with the same reason (digits in the reason are collapsed), not on the benign list (`no_errors_detected`, `automation_halted:*`) |
| `NEVER_FIRED` | enabled task whose cron/timezone is invalid, or older than two fire intervals with no runs, or with a NULL or stale `next_fire_at` (age-gated so a new task is not flagged) |
| `MISCONFIGURED` | per-type payload check fails, e.g. `log_check`/`log_pull` with no resolvable Coolify app uuid, `teab` without `teab_repo_ident` |
| `DEAD_SESSION` | the bound session is deleted or long offline |
| `OPTIMIZE` | proposal-only: hot cadence with no change, top-decile prompt length, duplicate enabled tasks |

### Fixes: three kinds, report-only by default

Only three fix kinds exist, each writing an **input column the dispatcher reads at fire time**:
`normalize_timezone` (`timezone`), `backfill_payload_from_sibling` (`payload.application_uuid`, only
when exactly one unambiguous sibling exists), `rebind_dead_session` (`session_id`, and `target_id`
when it equalled the old session, only when exactly one live same-repo candidate exists). The allowlist
is a closure-backed read-only structure; anything else throws `unlisted_fix_kind` before any SQL. The
writer never touches `enabled`, `prompt`, cadence, caps or env (static guard
`task-qc-never-disables.test.ts`), refuses a row with an open run or a shared live session
(`skipped_in_flight`), and applies each fix in one transaction (`FOR UPDATE`, audit-set re-check,
precondition re-check, UPDATE, same-transaction audit row with before/after and rollback SQL).

Registry-owned columns are deliberately not fixable. `next_fire_at` mirrors the live job registry, so
a DB-only rewrite would hide an unarmed job. **Limitation (honest):** an unarmed or never-fired job is
reported as a **proposal** carrying the exact PATCH that re-arms it (`PATCH {enabled:true}` through the
route), not an automatic repair. Cadence and prompt changes are proposals only.

### Flags and arming order

| Env | Default | Notes |
|---|---|---|
| `REMO_TASK_QC_ENABLED` | OFF | `1\|true\|yes\|on`; read at call time |
| `REMO_TASK_QC_AUTOFIX` | OFF | inert unless ENABLED is also on; OFF means zero `UPDATE scheduled_tasks` |
| `REMO_TASK_QC_FAIL_STREAK` | `3` | non-positive or unparseable becomes 3 |
| `REMO_TASK_QC_CADENCE` | `0 9 * * *` | seed cron; invalid or faster than hourly becomes the default |

Recommended arming order: `ENABLED` on with `AUTOFIX` off for at least a week of digests (read them,
confirm the detectors do not lie), then `AUTOFIX` on. Rollback of any applied fix: run the
`rollback_sql` stored on its `task_qc_findings` row (also shown in the digest).

### Bounds (constants, not knobs) and the lifetime counter

There is **no token cap** for the engine because it spends no tokens. A pass is bounded by frozen
constants in `TASK_QC_BOUNDS` (500 audited tasks, 50 history rows per task, 25 fixes per pass, 200 rows
written per run, 60 s wall-clock); `clampBounds()` can only lower
them. The wall-clock is a HARD bound: every QC transaction (the read, each fix, each proposal write,
each lookup) arms the time left as `SET LOCAL statement_timeout` before any lock wait, the database
cancelling a statement (57014 / 55P03) ends the pass `truncated` with an unpersisted `deadline` proposal
(a cancelled fix transaction rolls back whole), a fix re-arms before EVERY statement (PostgreSQL applies the timeout per
statement), the wait for a pooled connection, the kill-switch check and the app-uuid resolver are raced against the
deadline, and the digest send and delivery mark share the run's deadline (nothing starts past it; the rows are
reported again next run). One run holds at most one open `task_qc` run per user (per-user advisory lock claim). Each run
reserves one slot of the Phase 4 lifetime inject counter under key `taskqc:<userId>`
([usage-cost.md](usage-cost.md) "PTYCAP Phase 4"); exhausted means the run finalizes `skipped` with
`lifetime_inject_exhausted:*`. The slot is released if the engine throws.

### Digest and failure email

One direct email per run, only when there is something new: applied fixes first, then newly recorded
findings (a same-day repeat of an already-recorded finding sends nothing; zero findings sends nothing).
Built from typed fields only, with fixed per-kind command templates, separate text/HTML escaping and
ASCII-only output. If the engine throws, one plain typed-code **ENGINE failure** email is sent (one
`ENGINE` finding per task per UTC day), never the raw error. Findings are idempotent on
`(user_id, task_id, detector, evidence_sig, day)`.

### Kill switch

The Phase 4 check runs before any work with a user anchor and no session. Global, user and env scopes
stop the auditor; a session-scoped halt (even on a session it audits) does not. With the flag OFF the
fire returns before the kill-switch block (no automation is performed, so nothing is weakened). When
halted mid-pass the writer re-checks once before its first write and the pass becomes read-only
(`halted_read_only` proposals).

### API contract for the row

`POST /api/scheduled-tasks` with `task_type='task_qc'` is `400 task_qc_machine_seeded` (only the boot
seed creates it). `DELETE` is `409 task_qc_system_task`. `PATCH` accepts only `enabled`, a cadence
(`cron_expr`) and `timezone`; any differing locked key is `400 task_qc_field_immutable` (with `fields`),
a cadence that is invalid or faster than hourly is `400 task_qc_cadence_invalid`. Run Now is allowed.
`PATCH` with `task_type='task_qc'` on any OTHER task is likewise `400 task_qc_machine_seeded` (it cannot be
a second way to create an auditor row).
A `task_qc` run never fires a post-run chain or another `task_qc`.

### Concurrency and delivery notes

The safe-fix writer locks the task row `FOR UPDATE` (the FK key-share of any run insert for that task,
session-bound or not, conflicts with it) and the target `sessions` row `FOR UPDATE` (`scheduled_task_runs.session_id`
references it, so a run for ANY task on that session conflicts too) before it probes for in-flight runs and
writes: a run either commits before the probe or waits for the writer. Run insertion itself is unchanged
(no trigger, no advisory lock, nothing added with Task QC off); a round-1 trigger that did this is dropped at
boot if present. Proposal rows carry `digest_sent_at`: a finding is re-reported on a
same-day re-run until a digest containing it was delivered; only a successful send marks it, and only the
findings the digest actually rendered (a size or count cut leaves the rest to be reported again). An applied
`normalize_timezone` corrects the stored column only; the cron job is re-armed at the next hub restart or
task edit (the digest says so). `SKIP_FOREVER` treats `target_offline`, `no_online_supervisor`,
`launch_pending` and the daily cost cap reasons as benign.

### Seed

At boot, before `schedRegistry.loadAll()` and `schedCatchup.runOnce()`, `seedTaskQcTasks()` inserts one
row per user with at least one auditable task (`ON CONFLICT (user_id) WHERE task_type = 'task_qc' DO
NOTHING`, `session_id` NULL, cadence `REMO_TASK_QC_CADENCE`). A user who gains their first auditable
task after boot is seeded on the next boot. No `UPDATE` or `DELETE` is ever issued by the seed, and
`schema.sql` carries only DDL (`task_qc` in the `task_type` CHECK, the per-user partial unique index,
`task_qc_findings`).

## Environment variables

The scheduler does not introduce new required env vars. Optional vars:

| Var                | Used by                          | Default                          | Purpose                                              |
|--------------------|----------------------------------|----------------------------------|------------------------------------------------------|
| `REMO_PUBLIC_URL`  | `post-run/dispatcher.ts`         | `https://app.remo-code.com`      | Prefix for `{{run_url}}` template variable           |
| `COOLIFY_TOKEN`    | `senders/coolify.ts` (`log_check`)| —                               | Coolify API auth for `log_check` task type           |
| `E4A_API_KEY`      | `post-run/email.ts`              | —                                | emails4agents key for `notify_email` action          |
| `E4A_BASE_URL`     | `post-run/email.ts`              | `https://api.emails4agents.com`  | emails4agents base URL                               |
| `E4A_INBOX_ID`     | `post-run/email.ts`              | —                                | Inbox to send through                                |
| `REMO_E2E_DB_URL`  | `hub/test/scheduled-tasks.e2e.test.ts` | —                          | Disposable Postgres for e2e tests (skipped if unset) |
| `REMO_RUN_MAX_MS`  | `scheduler/run-reaper.ts`        | `21600000` (6h)                  | Max age of a `pending` run before the reaper finalizes it `failed/run_timeout` (non-positive/non-finite ⇒ default) |
| `REMO_RUN_REAPER_INTERVAL_MS` | `scheduler/run-reaper.ts` | `300000` (5min)              | Stale-run sweep cadence                              |
| `REMO_RUN_REAPER_DISABLED` | `scheduler/run-reaper.ts`    | unset                            | Escape hatch (`1\|true\|yes\|on`) — sweep is a no-op |

Per the global rule, email notifications always default to **emails4agents**
— never SendGrid/Postmark/Mailgun/Resend without explicit user request.

---

## Notes-field templates (web editor UX)

For structured task types (`continue_dev`, `log_check`, `security_scan`)
the editor pre-fills the **Notes** textarea with a starter prompt template
defined in `web/src/lib/task-templates.ts`. Behavior:

- New schedule → notes pre-populated with the matching template.
- Switching task type → swaps in the new template, but only if current
  notes are empty OR still exactly match a known template (preserves user
  edits via `isReplaceableNotes`).
- Editing an existing schedule → never overwritten; saved value loads as-is.

Post-run actions (`PostRunActionsEditor`) similarly pre-fill `config` with
sensible `{{template_var}}` defaults on action create + type-change via
`defaultActionConfig()` — email subject/body, Telegram body, web-push
title/body, etc. Empty config is no longer the default.

When adding a new templated task type, drop the prompt body into
`web/src/lib/task-templates.ts` and register it in `TASK_TEMPLATES`.

---

## How to add a new task type

1. Add the new enum value to `TaskTypeEnum` in
   `hub/src/api/scheduled-tasks.ts` and to the `TaskType` union in
   `hub/src/db/scheduled-tasks-dal.ts`.
2. Add a sender at `hub/src/scheduler/senders/<name>.ts`. For a SESSION-targeted
   type, model it on the Round-2 `senders/agent.ts` adapter: build a `RunStore`
   over the existing run row + `PipelineDeps` (the same `gates` list as the
   agent sender, `isOnline`, `replay`, `onParkExpire`, `send`) and call
   `dispatch(req, deps)` from `hub/src/dispatch/pipeline.ts`. Finalize lands via
   `RunStore.onFinalize` (driven by `dispatch.onSessionReply` in
   `hub/src/ws/agent.ts`), which calls
   `finalizeRun(runId, status, error?, { cost_usd, duration_ms, output_snippet })`
   — that is the seam that fires the post-run action pipeline. A non-session
   (supervisor/coolify) sender owns its own lifecycle directly.
3. Add a `case 'your_type':` branch to `routeToSender` in
   `hub/src/scheduler/dispatcher.ts` that dynamically imports your sender.
4. A session-targeted type does NOT touch `scheduler/session-queue.ts` (the
   back-compat shim) — the shared `dispatch()` pipeline owns the per-session
   queue + promotion. Offline parking goes through `getGraceBuffer()`.
5. Add a UI radio option in `web/src/components/ScheduleEditor.tsx` and a
   payload editor.
6. Add a unit test in `hub/test/scheduler.test.ts` for any new pure-logic
   helper your type introduces.

---

## How to add a new post-run action type

1. Extend the discriminated union in
   `hub/src/scheduler/post-run/schema.ts` with a new variant (zod `object`
   with `type: z.literal('your_type')` and a `config` shape).
2. Add an executor at `hub/src/scheduler/post-run/<your_type>.ts`
   exporting `executeYourType(action, { userId, templateVars, payload? })`.
3. Wire it into the `switch` in
   `hub/src/scheduler/post-run/dispatcher.ts` (`executeAction`).
4. Extend the editor at `web/src/components/PostRunActionsEditor.tsx`
   with a type-specific config block.

---

## Testing

- **Unit tests:** `cd hub && bun test test/scheduler.test.ts` — 41 tests
  cover cron, queue, catch-up math, post-run schema + cycle detector,
  template renderer, condition matcher, aggregator, chain depth cap.
- **E2E:** `cd hub && REMO_E2E_DB_URL=... bun test test/scheduled-tasks.e2e.test.ts`.
  Without `REMO_E2E_DB_URL`, the e2e cases are skipped.

---

## Phase 11 — Structured workflows + runtime context

**Task-type narrowing.** Three user-pickable roots (`dev`, `security`,
`log_check`) plus nine chained step kinds plus internal `triage`. Legacy
`prompt`/`skill`/`continue_dev` rewritten to `dev` by the schema migration
in `hub/src/db/schema.sql` (commit `b9edb82`) and the standalone data
script `hub/scripts/migrate-task-kinds.ts`. The legacy `prompt` column
is preserved verbatim — no auto-explosion (PLAN.md decision #7).

**Workflow chaining.** A `dev`/`security`/`log_check` save creates three
pre-chained `scheduled_tasks` rows; each step has its own `chain_task`
post-run action pointing at the next step's task id. `nextStepInWorkflow`
in `hub/src/scheduler/workflows.ts` is the canonical ordering table and
is consulted by `post-run/chain.ts` for audit logging (mismatched edges
are logged, never blocked — chain_task remains authoritative).

**Workflow templates.** Prompt templates live as static repo `.md` files
under `hub/src/scheduler/prompts/<workflow>/<step>.md`. Loader at
`hub/src/scheduler/prompts/loader.ts`. Nine step files shipped:

- `dev/plan.md`, `dev/execute.md`, `dev/ship.md`
- `security/scan.md`, `security/triage.md`, `security/fix-or-issue.md`
- `log_check/pull.md`, `log_check/classify.md`, `log_check/triage.md`

Each template is interpolated with `{{user_prompt}}` (one shared slot
across all three steps per PLAN.md decision #2), `{{runtime_context}}`,
and `{{prior_step_output}}`.

**Runtime context injection.** `hub/src/scheduler/context/build.ts`
assembles a JSON object from: project type (`context/project-type.ts`),
deploy target (`context/deploy-target.ts`), version (`context/version.ts`),
global-rules digest (`context/global-rules-digest.ts`), design preferences
(`context/design-preferences.ts`). The agent sender prepends a
`## RUNTIME CONTEXT` block BEFORE `## TASK`; the `Summary:` directive
stays at the very end. The exact JSON is persisted to
`scheduled_task_runs.runtime_context_snapshot` (new nullable JSONB) for
audit + repro; the rendered string is NOT written to `messages` (the
existing invariant that runtime-only directives never enter chat history).

**UI compaction.** `web/src/components/ScheduleEditor.tsx` replaced the
card-grid task-type picker with a single `<select>` (three options) and
the target picker with a sibling `<select>`. Desktop layout switched to
`md:grid-cols-2`/`md:grid-cols-3` groupings; mobile stacking unchanged.

**Cost cap.** Per-user-per-day. A workflow CAN be cut mid-chain when the
cap trips between steps (PLAN.md decision #4 — status quo).

---

## Known follow-ups

- Drop the legacy v0 scheduler (`hub/src/scheduler/index.ts`) once we've
  confirmed there are no v0-shaped tasks in production.
- Add a `users.timezone` column to drive `sumTodayCostForUser` so users in
  TZs other than UTC see the right "today" boundary without per-task TZ
  inheritance.
- `scheduled_task_runs.session_id` should be `NOT NULL` for all
  `target_kind = 'session'` rows — currently nullable while migration is
  in flight.
- Wire a test Postgres harness (pg-mem or testcontainers) so the e2e file
  can run in CI without manual env setup.
