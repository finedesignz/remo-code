# CLAUDE.md

Guidance for Claude Code working in this repo. **Durable rules + a map only.** Deep
per-subsystem and per-phase detail lives in `docs/` (context-mode indexed, read on
demand) — see the Docs map below. Full historical rollups: [docs/claude-architecture-notes.md](docs/claude-architecture-notes.md).

## Preferences (global, not duplicated here)

- UI/UX (color, spacing, font, layout, theme) → `~/.claude/design-preferences.md`
- Stack / components / data-flow / persistence → `~/.claude/architecture-preferences.md`
- Ports / Coolify / infra → `~/.claude/infrastructure.md`

Read those before any design or architecture decision. Never restate their contents here.

## Workflow: always use git worktrees for new features

**Mandatory.** New feature/phase/non-trivial refactor → create a worktree off `origin/main`
and do ALL work there. Never build on the primary checkout — parallel sessions wipe
uncommitted/untracked files when they switch branches or `git clean`.

```bash
cd C:/Users/artic/GitHub/remo-code
git fetch origin
git worktree add ../remo-code-feat-<slug> -b feat/<slug> origin/main
cd ../remo-code-feat-<slug>          # all work, commits, .planning/ docs happen here
```

PR `feat/<slug>` → `main`. After merge: `git worktree remove ../remo-code-feat-<slug> && git branch -D feat/<slug>`.
Exceptions: trivial single-file bugfixes, doc edits.

## What This Is

Web app to chat with Claude Code / Codex sessions remotely from any browser or phone.
A local supervisor spawns the CLI with `--input-format stream-json --output-format
stream-json`, giving the web UI full visibility into thinking, tool calls, and streaming
text. Also ships scheduled tasks, error capture, grid view, an orchestrator session, a
Telegram bridge, and Revanote annotation intake (see Docs map).

## Architecture

```
Browser (React SPA)
    ↕ WebSocket /ws/client  +  REST /api/*
Hub Server (Bun + Hono, port 3040)
    ↕ WebSocket /ws/agent
Remo Code Supervisor desktop app (Tauri MSI, one per host)
    ↕ subprocess stdin/stdout (stream-json)
Claude Code CLI / Codex CLI (one persistent process per session)
```

Three packages in a Bun workspace:
- **hub/** — Bun + Hono HTTP/WS server. Titanium hosted login (`/auth/*`) + opaque-cookie auth, session
  management, relays messages + activity events between web clients and supervisors. Serves
  the built SPA as static files in prod.
- **web/** — React 19 + Vite + Tailwind CSS 4 SPA. WebSocket to hub for real-time chat.
- **supervisor/** — Local tray app. `supervisor/src/` is Bun TS source; `supervisor/tauri/`
  compiles it via `bun build --compile` into a sidecar binary + Windows MSI. One per host.
  Connects to `/ws/agent` with an API key, spawns Claude/Codex CLIs on demand, relays
  stream-json events to the hub.

## Git Hooks

Run once per clone: `git config core.hooksPath .githooks`. Wires a `commit-msg` hook that blocks Google Antigravity IDE autosave commits (bare `sync` message, staged `node_modules/` paths, force-added gitignored files). Override for a genuinely intentional matching commit with `ALLOW_AUTOSAVE_COMMIT=1 git commit -m "..."`.

## Commands

```bash
bun install                                  # deps (repo root)
bun run dev:hub                              # hub server (3040)
bun run dev:web                              # web dev server (5173)
bun run build:web                            # build web for prod
bun run check-baseline                       # QC gate (per-file test isolation; tools/regression-baseline.json)
bun run docs:sync                            # regenerate docs/openapi.json + docs/api.md
cd supervisor/tauri && cargo tauri build     # build supervisor MSI
```

Legacy `npx remo-code-agent` / `claude-remote` is retired (2026-05-26) — install the Tauri
Supervisor MSI from https://github.com/finedesignz/remo-code/releases/latest. The legacy spawn
path is hard-disabled in the supervisor (Phase 09): `session.start` finalizes as
`stopped`/`legacy_agent_spawn_disabled` instead of respawn-looping; backoff caps at
`MAX_RESTART_COUNT=10`. Canary test `supervisor/test/no-legacy-agent-spawn.test.ts` fails the
build if the retired package name or `--append-system-prompt` reappears.

## Local Supervisor (only supported connection)

`supervisor/src/index.ts`, compiled into the Tauri sidecar, runs as a tray app on the dev
machine. Connects to `/ws/agent` with an API key; hosts one CLI subprocess per active session
(spawned lazily on first user message), kept alive between messages for full conversation memory.

- **Session resume** by matching `project_dir` — restart reconnects with full history.
- **Several sessions per directory** (MSESS-03/04, `supervisor/src/session-handle.ts`): `session.start` may carry a
  hub-minted UUID `session_handle`; absent = the repo's primary session, unchanged. The supervisor keys its runner,
  duplicate check and spawn circuit breaker on the handle, echoes it in the `/ws/agent` auth and `session_inventory`,
  and advertises the `session_handle` capability. A handled stream-json CLI runs with `--session-id <handle>`, then
  `--resume <handle>` once that transcript exists. A refused handle (close 4002, or `auth_error`
  `unknown_session_handle` / `session_disconnected` / `session_handle_dir_mismatch`) is final: never retried, and never
  retried without the handle. `branch`/`pull` pre-flight is skipped while any session is live in the directory.
  PTY sessions do NOT resume their own CLI conversation after a full app restart (the PTY argv allowlist has no
  resume flag). **New signed MSI required.**
- **Primary vs additional sessions** (MSESS): `sessions.session_handle IS NULL` = the one primary session of a
  directory/repo; non-NULL = an additional session, bound only by that handle (`hub/src/db/session-handle-dal.ts`).
  Any lookup by `project_dir`/`repo_key` that picks a session for automation must filter `session_handle IS NULL`.
  A person adds one with `POST /api/sessions/:id/additional`, by default in a git worktree the supervisor makes
  (`hub/src/sessions/worktree.ts`); only a worktree carrying the supervisor's own marker may ever be removed.
  See [docs/github-session-keying.md](docs/github-session-keying.md).
- **Shared working trees** (MSESS-08, `hub/src/sessions/shared-tree.ts`): create an additional session only through
  `createAdditionalSession`; on an occupied directory it requires the user's acknowledgement
  (`sessions.concurrent_writes_acknowledged`, which a CHECK makes mandatory on every row with a handle). Every machine
  gate list carries `sharedTreeGate` (pinned by `hub/test/shared-tree-coverage.test.ts`); human surfaces never do.
- **Session inventory push** (supervisor ≥0.5.7): `session_inventory` every 10s, hub stores it
  in `hub/src/ws/supervisor-registry.ts` and folds it into `GET /api/sessions`'s `active` flag.
- **Periodic repo inventory rescan** (`supervisor/src/hub-client.ts`, fix/supervisor-periodic-repo-rescan):
  the supervisor re-emits `supervisor.repo_inventory` on a timer so a repo cloned/forked AFTER connect
  reaches the hub WITHOUT a reconnect or a hand-edit of `supervisor.json`. Fires once on `auth_ok`, then
  every **`REMO_REPO_INVENTORY_INTERVAL_MS`** (supervisor process env; default **300000** = 5min;
  non-positive/non-finite ⇒ default). Cancelled on disconnect (like the session-inventory push). An
  in-flight-scan guard (`repoInventoryInFlight`) prevents a slow scan from overlapping the next tick.
  The web "Refresh repos" button also forces a fresh full scan: `POST /api/supervisors/:id/scan` first
  sends the allowlisted `supervisor.rescan_repos` command (supervisor replies `supervisor.rescan_ack`),
  THEN reads the enriched legacy `repo.scan` — so a just-cloned repo appears on demand. A pre-fix
  supervisor that doesn't handle `rescan_repos` times out and the route falls through to `repo.scan`
  unchanged (no regression). **A new signed supervisor MSI is REQUIRED** for the supervisor half
  (periodic rescan + `rescan_repos` handler) to reach installed hosts.
- **Idle teardown** (`hub/src/ws/idle-teardown.ts`): subscriber count → 0 starts a
  `REMO_SESSION_IDLE_GRACE_SECONDS` timer → `shutdown`/`idle_no_subscribers`. Orchestrator
  session is exempt. On `shutdown` receipt the supervisor writes a fail-open "memory before
  killing" breadcrumb (`supervisor/src/runners/session-breadcrumb.ts` →
  `%LOCALAPPDATA%\remo-code-supervisor\session-breadcrumbs\<sessionId>.json`) recording
  why/when the live process was reaped. Transcript itself is never lost (resume-by-`project_dir`);
  the human-only PTY invariant forbids the hub injecting an agent turn pre-kill, so this is the
  only invariant-safe place to persist the breadcrumb.
- **Config:** `%APPDATA%\remo-code\supervisor.json` (Tauri first-run wizard; path is defined by
  `config_path()` in `supervisor/tauri/src-tauri/src/config_cmds.rs`). Not to be confused with
  `%LOCALAPPDATA%\remo-code-supervisor\`, which holds runtime state (session breadcrumbs,
  first-run marker) — not the config.

## Database

**PostgreSQL** (self-hosted, on Coolify). Schema in `hub/src/db/schema.sql` — idempotent DDL
only; **it re-runs in full every hub boot**, so data backfills MUST be one-shot scripts in
`hub/scripts/`, never inline in schema.sql. Core tables: `users` (identity + Titanium
`license_status` mirror; `titanium_account_id` login link; legacy `password_hash` column kept inert, no login reads it), `auth_sessions`
(opaque cookie sessions), `sessions`, `messages`, `api_keys`. All queries scoped by `user_id`.
Subsystem tables are documented in their respective `docs/*.md`.

## Settings UI (web)

`web/src/pages/SettingsPage.tsx` mounts exactly four tabs (`web/src/pages/settings/`):
**Connections · Credentials · Usage · Profile**. The old **Prompts** and **Orchestrator**
tabs are gone (milestone v-settings-overhaul, 2026-05) — both routes redirect to Connections.

- **Connections** — single responsive repo table; the orchestrator is a pinned special top
  "folder" row (enable/disable/start/stop in-row), not its own tab. **Per-supervisor root folders
  CAN be managed here** — a `SupervisorRootsEditor` above the repo table lists the active
  supervisor's scan roots (each removable) and takes an "Add folder" absolute path, including
  custom non-GitHub paths like `D:\ClientWork`. It whole-array `PATCH /api/supervisors/:id/roots`
  (step-up / recent-auth gated; `re_auth_required` surfaces the fresh-magic-link hint inline),
  then the supervisor rescans. The first-run wizard still seeds the initial root (hub URL + API
  key + ≥1 root).
- **Usage** — the automation stop switch (`AutomationSwitchCard`), the automation run limits with reset (`AutomationCountersCard`, hidden until something is counted), then a single "Claude Usage and Cost Controls" card (thresholds + daily cost cap merged);
  token counts under the `$` figures; autosave.
- **Profile** — display name + timezone (autosave); no Telegram card (the hub `/api/telegram/*`
  bridge still runs — see telegram-bridge.md). Default session falls back to the orchestrator
  when none is set. Admins also get an **Accounts** card there (add, disable, enable; docs/auth.md).
- **Accent = blue** (orange is CTA-only; never indigo — enforced by `web/test/no-indigo.test.ts`).
  Rationale + tokens live in `~/.claude/design-preferences.md`; do not restate here.
- **Per-session auto-nudge:** nullable `sessions.auto_nudge` overrides the user global
  (`users.auto_nudge_idle_sessions`); effective = `session.auto_nudge ?? globalDefault`.
  `PATCH /api/sessions/:id/auto-nudge`; per-row toggle in the sidebar; nudge dispatch is
  client-side in `ChatLayout`.

## WebSocket Protocol

`/ws/agent` (supervisor) and `/ws/client` (browser). All messages Zod-validated in
`hub/src/ws/protocol.ts` + `agent-protocol.ts`.

- **`/ws/agent`** — auth `{ api_key, project_dir, hostname }` (SHA-256 hash); supervisor sends
  `thinking`/`text_delta`/`tool_use`/`tool_result`/`status`/`assistant_message`; hub sends
  `user_message`/`cancel`/`ping`; 30s heartbeat. Keyed by `api_keys`, **never** user license.
- **`/ws/client`** — auth `{}` (identity = the opaque session cookie on the upgrade; no bearer login); client sends `send_message`/`subscribe`; hub sends
  `message`/`session_status`/`session_list` + activity events.
- Both: 5s auth timeout, 20 conns/IP, per-conn rate limits. `subscribe` accepts single
  `session_id` or multi `session_ids` (cap 12, for grid view).

## Key Design Decisions

- Persistent CLI process per session; resume by `project_dir`.
- Activity events (thinking, tool use) are ephemeral — only the final `assistant_message` persists.
- File attachments: text inlined into message content; images as base64 data URIs.
- Theme via CSS custom properties (`--bg-primary`, `--text-primary`, …).
- Session tokens: `remo_` prefix + 32 random bytes (base64url), stored as SHA-256 hashes.
- Subscription quota (4 windows: `five_hour`, `seven_day`, + Max-only `seven_day_opus` /
  `seven_day_oauth_apps`) polled by the **supervisor** (`supervisor/src/usage/oauth-poll.ts`,
  5-min interval), not the hub — OAuth token stays in `~/.claude/.credentials.json` on the dev
  machine and is **never** serialized to the hub; only the parsed util%/`resets_at` windows are.
  Hub keeps an in-memory snapshot (`hub/src/usage/store.ts`), rebroadcasts via WS
  `subscription_usage`; web renders util + Opus pill + reset countdown (`UsageStrip`/`UsageTab`).
  The poll ships only with the supervisor MSI (≥0.7.0).

## Environment Variables

- **hub/.env:** `DATABASE_URL`, `JWT_SECRET` (min 32), `PORT` (3040), `HUB_ALLOWED_ORIGINS`.
  Titanium / Telegram / mobile / scheduler envs are documented in the relevant `docs/*.md`.
- **web/.env:** `VITE_HUB_URL`.
- **Supervisor:** Tauri wizard → `%APPDATA%\remo-code\supervisor.json`.
- **`REMO_MSESS_UI`** (default **OFF**; accepts `1|true|yes|on`): shows the "+" that starts another session on
  a repo (MSESS-09). Turn it on only once MSESS-05 and 06 are live.
- **Optional:** `REMO_SESSION_IDLE_GRACE_SECONDS` (default 14400 = 4h; `0` disables idle teardown),
  `REMO_ORCHESTRATOR_AUTOLAUNCH` (`false` disables auto-launch), `REMO_ORCHESTRATOR_LAUNCH_TIMEOUT_MS`
  (default 120000; an open orchestrator run whose session never came online within this window is
  closed `launch_timeout` and relaunched by the next Start, instead of answering `already_running`
  forever; a live online/thinking session is never treated as stale), `TITANIUM_BYPASS` (currently
  `true` in prod; a LICENSE switch only — see docs/auth.md),
  `COOLIFY_TOKEN`, `E4A_*`.
- **Login (Titanium hosted login, docs/auth.md):** `REMO_PUBLIC_URL` (hub origin; callback + the
  required `Origin` of every login POST), `REMO_BOOTSTRAP_ADMIN_EMAIL` (first user only, empty
  users table; no self-signup), The Titanium hosted login is the ONLY login (no password, no own magic link, no in-app email form). `SESSION_SECRET` (min 32) also keys the pending-login cookies (HKDF).
- **Dispatch queue depth + silent-hook ceiling** (`hub/src/dispatch/pipeline.ts`, fix/revanote-session-busy):
  **`REMO_DISPATCH_MAX_WAITERS`** (default **50**) — FIFO waiters per session behind the in-flight run (was 1,
  which dropped every Revanote comment past the second in a burst as `session_busy`); **`REMO_DISPATCH_HOOK_MAX_MS`**
  (default **7200000** = 2h) — `startHookReaper()` finalizes a `shouldFinalize`-gated hook (revanote) that never got its
  envelope and no further messages, then promotes the next waiter. Promoted waiters always re-run the full gate list.
- **Ghost-session reaper** (`hub/src/ws/ghost-reaper.ts`): a boot-started sweep that reaps
  **ghost sessions** — a `sessions` row stuck `status='online' AND hostname IS NULL` with a live
  phantom agent channel but no genuinely-live CLI behind it (a hostname-less `/ws/agent` re-auth;
  see the agent-auth path in `hub/src/ws/agent.ts`). A ghost fools the orchestrator inject's
  `getChannel != null` liveness check, so it dispatches into the void and autospawn never fires.
  The sweep closes the phantom socket (`4004 ghost_reaped`), unregisters the channel, and flips the
  row `offline` so the next tick autospawns a real session. Never reaps `is_orchestrator=true`.
  Knobs: **`REMO_GHOST_GRACE_MS`** (default **120000** = 2min; non-positive/non-finite ⇒ default) —
  min age of the online+hostname-NULL signature before it's a ghost; **`REMO_GHOST_SWEEP_INTERVAL_MS`**
  (default **60000**) — sweep cadence; **`REMO_GHOST_REAPER_DISABLED`** (accepts `1|true|yes|on`) —
  escape hatch making the sweep a no-op. Companion inject-side guard: `injectOrchestratorPrompt`
  routes ghosts to `maybeAutospawnOffline` via an `isSessionLive` check (channel present AND NOT a
  ghost) instead of the raw `getChannel != null`.
- **Dead-session reaper** (`hub/src/ws/dead-session-reaper.ts`, fix/dead-session-online): a session
  whose CLI exited kept its `/ws/agent` socket (the supervisor forgot the run, not its bridge), so it
  looked `online`, swallowed every dispatch and was never restarted. The supervisor now retires the
  bridge with the run (`retireBridge` in `process-manager.ts` — **new signed MSI required**); the hub
  sweep covers old supervisors: a channel absent from its host supervisor's FRESH `session_inventory`
  for **`REMO_DEAD_SESSION_GRACE_MS`** (default **120000**) gets `shutdown` + close 4002, row
  `offline`, and its dispatch slot released. Positive knowledge only — no fresh inventory for the host
  (older than **`REMO_DEAD_SESSION_INVENTORY_MAX_AGE_MS`**, default 60000) ⇒ never reaped. Cadence
  **`REMO_DEAD_SESSION_SWEEP_INTERVAL_MS`** (30000); **`REMO_DEAD_SESSION_REAPER_DISABLED`** escape hatch.
- **Closed-out runs release their slot** (fix/stuck-busy-slot): `releaseClosedRun` /
  `releaseClosedRunByToken` (`hub/src/dispatch/pipeline.ts`) disarm the finalize hook of a run closed
  elsewhere and re-dispatch the next waiter — called by the scheduler run-reaper, the orchestrator
  stale-lock reaper (no longer `abandon()`s waiters) and the dead-session reaper. `endRun` (hub-closed
  runs) and `endOpenRunsForSession` also free `supervisors.current_run_id` via the guarded
  `releaseSupervisorSlotIfClosed`.
- **Revanote pushed-commit gate + quiet alert** (docs/revanote.md): a `resolved: true` reply is
  accepted only when its `commit_sha` is verified on GitHub (`hub/src/revanote/commit-verify.ts`);
  otherwise it becomes `resolved:false` / `unverified_resolve:<reason>`, fail-closed.
  **`REMO_REVANOTE_REQUIRE_PUSHED_COMMIT`** (default ON; `0|false|no|off` disables). The quiet watch
  (`hub/src/revanote/quiet-watch.ts`) alerts (Telegram + in-app + email) when every client site goes
  quiet — backlog waiting and none resolved, or intake stopped. Knobs `REMO_REVANOTE_QUIET_*`
  (window 24h, backlog min age 1h, baseline 7d, cooldown 12h, check 15min) and
  **`REMO_REVANOTE_QUIET_ALERT_DISABLED`**.
- **`REMO_ORCHESTRATOR_ENABLED`** (default **OFF** / `'0'`; accepts `1|true|yes|on`): gates the
  **auto-dev orchestrator** live cycle path (Phases 21–32). When OFF,
  `registerCycleRunnerIfEnabled()` (the ONLY caller of the Phase-22 queue `setCycleRunner`) is a
  no-op, so the routine-queue drain worker (`hub/src/orchestrator/queue.ts`) claims nothing AND
  the due-scan enqueue tick never starts — nothing is registered/enqueued/injected; prod stays
  fully dormant on the e2e-unproven queue. `registerCycleRunnerIfEnabled()` is called once at boot
  (`hub/src/index.ts`). Companion knobs: `REMO_ORCHESTRATOR_GLOBAL_CONCURRENCY` (default 2, global
  concurrent-cycle cap), `REMO_ORCHESTRATOR_DRAIN_INTERVAL_MS` (default 1000, drain interval),
  `REMO_ORCHESTRATOR_TICK_INTERVAL_MS` (default 60000, Phase-32 due-scan enqueue interval),
  `REMO_ORCHESTRATOR_STALE_LOCK_MS` (default 14_400_000 = 4h — the stale-lock reaper's threshold;
  fixes a wedge where a session whose CLI turn never completes holds the in-memory `SessionQueue`
  lock forever, silently skip-forever-ing `"run live"`) and `REMO_ORCHESTRATOR_REAP_NOTIFY_COOLDOWN_MS`
  (default 3_600_000 = 1h — min gap between repeat reap notifies for the same session; see
  `hub/src/orchestrator/stale-lock-reaper.ts`). The
  Phase-32 controller→wave wiring drives dependency-aware waves directly from each tick's DUE rows
  (`hub/src/orchestrator/controller.ts` `makeCycleRunner`→`runWavesFromDueRows`). **Milestone TMAC
  (2026-06-08): the cycle-runner now defaults to the resume-heartbeat MACRO path** — `useMacroPath()`
  routes each tick through `runMacroCycle` (resolve `scheduled_tasks.macro_task_type` → one autonomous
  macro prompt via `task-macros.ts`, reconcile the prior reply's `<<STATE>>`/`<<NOTIFY>>`/`<<GATE>>`
  sentinels via `sentinels.ts` into `routine_run_log` + stage-gated `notify.ts` fan-out, halt on an open
  mandatory gate per `lifecycle_stage`, else re-inject — cost-capped). The legacy per-micro-command-row
  wave path and its **`REMO_ORCHESTRATOR_LEGACY_WAVES`** rollback flag are **DELETED** — the macro path
  is the ONLY cycle path, guarded by `hub/test/orchestrator-macro-path-guard.test.ts`. Verify-tail target
  envs (no-op when unset): `REMO_VERIFY_APP_UUID`, `REMO_VERIFY_BASE_URL`, `REMO_VERIFY_ROUTES`
  (default `/api/sessions,/openapi.json,/docs`), plus `COOLIFY_TOKEN`. Off-hours merge-to-main runs
  ONLY inside the merge row's `schedule_rule.active_window` (no separate env). Full architecture:
  [docs/auto-dev-orchestrator.md](docs/auto-dev-orchestrator.md).
- **`REMO_ORCHESTRATOR_AUTOSPAWN`** (default **OFF** / `'0'`; accepts `1|true|yes|on`; milestone BSA):
  gates the **build-session autospawn** capability — when a due `dev` build task's session is OFFLINE but
  its supervisor is online, the inject seam (`hub/src/orchestrator/inject.ts`) spawns a hub-visible
  supervisor-hosted session (reusing the scheduler `launchSessionForUser` primitive) and parks the macro
  prompt in grace, so the orchestrator can take an allowlisted repo due→PR. `isAutospawnEnabled()`
  (`hub/src/orchestrator/controller.ts`) carries `REMO_ORCHESTRATOR_ENABLED` (BOTH must be ON). True no-op
  when OFF / empty allowlist. Companions: **`REMO_ORCHESTRATOR_DAILY_TOKEN_CAP`** (default **20_000_000**
  = 20M tokens/day; non-positive/non-finite ⇒ falls back to the default AND the hub refuses to boot; only `REMO_ORCHESTRATOR_DAILY_TOKEN_CAP_DISABLED=1` disables it) — the **non-bypassable daily TOKEN
  ceiling** (`dailyTokenCapGate`, `hub/src/dispatch/gates.ts`), added ALONGSIDE the dollar cost cap because
  the cost cap is meaningless on a flat-rate Max subscription. **The token cap counts ALL FOUR buckets —
  `input + output + cache_creation + cache_read`** (`getTodayTokenTotal`, `hub/src/db/token-usage-dal.ts`).
  Cache-read is NOT free against a subscription rate limit: PR #335 excluded it, and the 2026-07 wedged
  tick-loop burned **2.83B cache-read tokens in 2 days** without ever tripping the I/O-only cap.
  **`REMO_ORCHESTRATOR_MAX_INJECTS_PER_HOUR`** (default **4**; non-positive/non-finite ⇒ disabled) — the
  **per-session inject-RATE ceiling** (`sessionInjectRateGate`), counting this session's injects in the
  trailing 60min from `routine_run_log` (outcome ∈ dispatched|queued|autospawn_launched|autospawn_parked);
  it makes a 1,440-turns/day tick loop impossible. And **`REMO_ORCHESTRATOR_AUTOSPAWN_DAILY_LAUNCHES`**
  (default **20**; non-positive/non-finite ⇒ disabled) — the per-day autospawn launch-count cap. Repo
  allowlist table **`orchestrator_autospawn_allowlist`** (per-user `repo_ident`; default EMPTY ⇒ drives
  nothing; `isRepoAutospawnAllowed`/`addRepoToAutospawnAllowlist` in `orchestrator-rows-dal.ts`). Flip
  runbook: [docs/orchestrator-autospawn-runbook.md](docs/orchestrator-autospawn-runbook.md).
- **`REMO_GOVERNED_AUTOMATION_PTY`** (default **OFF**; accepts `1|true|yes|on`, anything else OFF; PTYCAP
  Phase 3): read at call time by `governedAutomationEnabled()` in `hub/src/dispatch/governed-pty.ts`. OFF
  is a TRUE no-op - the dispatch gate (`governedAutomationPtyGate`) returns the byte-identical legacy
  human-only decision and the automation PTY preflight refuses everything. ON still admits
  NOTHING in production until Phase 5: the `kill_switch` and `lifetime_counter` governors are real since
  Phase 4, but no producer supplies a counter key yet, so the door refuses `lifetime_counter_key_missing`
  (fail closed). Flipping it in prod is an owner-only cutover. See
  [docs/usage-cost.md](docs/usage-cost.md) "PTYCAP Phase 3".
- **Automation kill switch + lifetime inject counter (milestone PTYCAP Phase 4)** — three env vars, all
  read in `hub/src/dispatch/automation-controls.ts`:
  **`REMO_AUTOMATION_KILL_SWITCH`** (truthy `1|true|yes|on`; default OFF) is the call-time **break-glass**:
  it is read at every halt check and engages the GLOBAL scope regardless of the database (it works with the
  DB down). It is a process env, so setting or clearing it needs a restart or redeploy and is therefore NOT
  immediate; the authenticated API engage is the immediate path. **`REMO_AUTOMATION_LIFETIME_INJECT_CAP`**
  (default **1000** per counter key; a non-positive or unparseable value REFUSES BOOT via the boot assertion
  in `hub/src/index.ts`, it never silently becomes unlimited). **`REMO_TOKEN_CAP_ALARM_PCT`** (default **60**;
  garbage or non-positive becomes 60 with a warning, never "off"; clamped to 100) is the percent of the daily
  token ceiling at which the owner is emailed once per local day. Routes (all under `/api/automation`,
  `hub/src/api/automation.ts`): `GET /kill-switch`, `POST /kill-switch/engage`, `POST /kill-switch/release`,
  `GET /lifetime` (counter list), `POST /lifetime/reset`. Details: [docs/usage-cost.md](docs/usage-cost.md) "PTYCAP Phase 4".
- **Task QC auditor (milestone PTYCAP Phase 8)** - four env vars, all read at call time in
  `hub/src/task-qc/flags.ts`. **`REMO_TASK_QC_ENABLED`** (`1|true|yes|on`; default **OFF**): OFF is a true
  no-op (no seed DB calls, a left-behind `task_qc` row is never armed, no email). **`REMO_TASK_QC_AUTOFIX`**
  (default OFF; **inert unless ENABLED is also on**): OFF is report-only, zero `UPDATE scheduled_tasks`.
  **`REMO_TASK_QC_FAIL_STREAK`** (default **3**; non-positive or unparseable becomes 3, never 0).
  **`REMO_TASK_QC_CADENCE`** (default `0 9 * * *`; invalid or faster than hourly becomes the default).
  The per-pass bounds (audited tasks, history rows, fixes, rows written, wall-clock) are **constants, not
  knobs** (`TASK_QC_BOUNDS`, a caller can only lower them), and **no token cap exists for the QC engine**
  because it is deterministic hub code that spends zero model tokens (`REMO_TASK_QC_TOKEN_CAP` was
  superseded; do not re-add it). Each run reserves one lifetime-counter slot under key `taskqc:<userId>`
  (shared `REMO_AUTOMATION_LIFETIME_INJECT_CAP`). Arming order: ENABLED on with AUTOFIX off for at least a
  week of digests, then AUTOFIX. Only three fix kinds exist (`normalize_timezone`,
  `backfill_payload_from_sibling`, `rebind_dead_session`); it never disables a task, edits a prompt or
  changes a cadence. Details: [docs/scheduled-tasks.md](docs/scheduled-tasks.md) "Task QC".
- **`REMO_PTY_INTERACTIVE`** (prod: **ON** since the 2026-06-04 cutover): drives the **web**
  default human surface — `GET /api/client-config` returns `pty_interactive`, and the SPA renders
  `TerminalSurface` (interactive `claude`/`codex` TUI over the Rust ConPTY) instead of the
  stream-json `ChatSurface`. The supervisor reads its OWN `REMO_PTY_INTERACTIVE` (process env) to
  route human turns through `selectHumanPtyRunner` → `ClaudePtyBridge` (Rust `pty_host.rs`).
  Requires supervisor ≥ v0.9.0 (the Rust-ConPTY wiring; older MSIs break on this flag). Backend
  selection gated by `claude_interactive_confirmed` (supervisor config.json / `REMO_CLAUDE_INTERACTIVE_CONFIRMED=1`)
  — operator-overridden to Claude-PTY now; **re-verify June-15 billing** (`docs/cutover-gate-june15.md`).
- **`REMO_TELEGRAM_TRANSCRIPT_TAIL`** (default OFF — **keep OFF in Coolify**): independently gates
  the Telegram outbound transcript-tail source. DECOUPLED from `REMO_PTY_INTERACTIVE` (#247) because
  transcript-tail reads on-disk CLI transcripts that don't exist in the hub container; with it OFF,
  Telegram outbound uses the host-agnostic stream-json event-bus. ChatSurface is **kept** as fallback
  (deletion still gated on the device attestation in [docs/cutover-gate-june15.md](docs/cutover-gate-june15.md)).
- **Live-session caps** (`hub/src/db/session-caps-dal.ts`, MSESS-05): **`REMO_SESSION_CAP_PER_REPO`**
  (default **4**; all worktrees of one GitHub repo share it) and **`REMO_SESSION_CAP_PER_USER`** (default
  **24**, across every host). Unset, below 1 or not a number means the default; the caps cannot be turned
  off. Enforced in `reserveSessionSlot` under its per-user advisory lock, on top of the host's
  concurrency budget, and refused as `at_capacity` with `scope: 'host' | 'repo' | 'user'` (429 on the
  routes). Counts one unit per session, host and directory, from open runs on a recently seen supervisor,
  sessions marked connected, and the CLIs connected supervisors list in `session_inventory`;
  the orchestrator and cloud sessions never count, and a restart does not count the CLI it replaces. A start that
  names only a path gets its run bound to that directory's primary session (never NULL when one exists).
- **Session-run leak backstop** (`hub/src/sessions/stale-run-reaper.ts`, fix/stop-the-bleed):
  boot-started sweep that closes OPEN `session_runs` rows **that nothing live backs** —
  `exit_reason='no_live_backing'`. `hub/src/sessions/budget.ts` derives the supervisor concurrency cap
  from `COUNT(session_runs WHERE ended_at IS NULL)`, so ANY leaked open run permanently eats a slot and
  eventually every launch 429s `at_capacity` (the "Start ▶ silently does nothing" wedge). The KNOWN
  leak — NULL-`session_id` rows that `finalizeOrphanedRunsForSupervisor` could never match, because
  SQL `NULL = ANY(...)` is NULL so `NOT (...)` is never TRUE — is fixed in the reconciler itself
  (`session_id IS NULL OR NOT (session_id = ANY(...))`); this sweep closes the whole CLASS (rows whose
  supervisor never pushes inventory again are invisible to the reconciler). **The predicate is POSITIVE
  KNOWLEDGE, SCOPED PER SUPERVISOR** — never age, never a global `UPDATE`. The sweep runs only for
  supervisors that are CONNECTED **and have pushed `session_inventory` at least once since boot**
  (`getInventoriedSupervisors()`); for those, and only those, "absent from your inventory" proves the
  session is gone. **Zero such supervisors ⇒ the sweep is a NO-OP** (a hub that just restarted knows
  nothing and must reap nothing — an empty live-set means "I don't know", not "nothing is alive"). A
  DISCONNECTED supervisor's runs are closed by `finalizeOpenRunsForSupervisor` on socket close, not here.
  NULL-`session_id` rows are attributed by their (NOT NULL) `supervisor_id`, so they are reaped by their
  owning supervisor's sweep. Age survives only as a grace within a supervisor's scope. A run a supervisor
  reports as live is NEVER closed here, however old (age alone cannot tell a leaked row from a legitimate
  7h TEAB build; force-closing one would free its slot while the CLI kept running). Knobs:
  **`REMO_SESSION_RUN_MAX_MS`** (grace, default **86400000** = 24h; clamped to a 60s floor **inside the
  DAL**, `SESSION_RUN_MIN_AGE_FLOOR_MS`, so no caller can turn it into a fleet-wide force-close),
  **`REMO_SESSION_RUN_REAPER_INTERVAL_MS`** (default **900000**), **`REMO_SESSION_RUN_REAPER_DISABLED`**
  (`1|true|yes|on`).
- **Supervisor spawn circuit-breaker self-heal** (`supervisor/src/process-manager.ts`,
  fix/stop-the-bleed): the breaker used to latch OPEN forever — no cooldown, no probe, no hub signal
  (prod 2026-07-07→11: zero CLI spawns for four days while the hub reported healthy). It now
  half-opens after a cooldown (5min, exponential to 30min, max 5 probes). **Half-open spawns nothing** —
  it ADMITS the next genuine hub-dispatched start as the probe (so the probe is cost/token-gated by
  construction; the supervisor never replays a prompt outside `dispatch()`). The breaker closes only
  once that probe has **SURVIVED** a 30s health window — spawning is not health (a startup crash-looper
  spawns every time); a probe that spawns then dies RE-OPENS the breaker and consumes a probe. It
  REPORTS state to the hub in the `session_inventory`
  frame (`circuit_breakers[]` → `hub/src/ws/supervisor-registry.ts` → `GET /api/supervisors`, plus a
  loud hub log on every new trip). `circuit_open` is a per-run start-rejection reason
  (`SUPERVISOR_START_REJECT_REASONS`), never a supervisor-wide `stopped`.
- **Status-server self-heal** (`supervisor/src/status-server.ts`, fix/headless-autoupdate): the
  loopback `/sup/status` server (127.0.0.1:**9106**, fallback **9197**) is now SUPERVISED —
  a failed bind retries on backoff (5s → ×2 → cap 5min, forever) instead of logging one
  `[status] failed to bind` line and running status-blind forever. The original defect was the
  in-use predicate: it tested only `/EADDRINUSE|address already in use/i`, but Bun's actual
  message is `Failed to start server. Is port 9106 in use?` — matching NEITHER, so the PRIMARY
  failure rethrew and the FALLBACK port was **never even tried**. A zombie listener (a dead PID
  still holding 9106) made that permanent. Health rides the `session_inventory` frame
  (`status_server: {healthy, port, last_error}` → `hub/src/ws/supervisor-registry.ts` →
  `GET /api/supervisors`), same pattern as `circuit_breakers`, so a supervisor with no status
  server is VISIBLY degraded. It never force-frees the port (no kill-by-name — CLAUDE.md rule 17).
- **Stale-run reaper** (`hub/src/scheduler/run-reaper.ts`): boot-started sweep that finalizes
  `scheduled_task_runs` stuck `status='pending'` (a dispatched run whose CLI turn never completed —
  nothing else finalizes it) as `failed`/`run_timeout` via the shared `finalizeRun`, so post-run
  actions + the email summary behave normally. Knobs: **`REMO_RUN_MAX_MS`** (default **21600000** =
  6h; non-positive/non-finite ⇒ default) — max pending age; **`REMO_RUN_REAPER_INTERVAL_MS`**
  (default **300000**) — sweep cadence; **`REMO_RUN_REAPER_DISABLED`** (`1|true|yes|on`) — no-op
  escape hatch. Finalizes with `only_if_active` (conditional `UPDATE … AND status IN
  ('pending','in_flight')`) — and so do the two finalizers that can complete AFTER a reap (TEAB's
  poll loop, the agent sender's reply path) — so a raced run is never double-finalized / its post-run
  chain never re-fires. **Ceiling coupling:** `REMO_TEAB_MAX_RUN_MS` (6h) == `REMO_RUN_MAX_MS` (6h) by
  default, so `task_type='teab'` rows use a per-row reap ceiling of
  `max(REMO_RUN_MAX_MS, REMO_TEAB_MAX_RUN_MS)` — a TEAB build is never reaped inside its own poll
  window (raising the TEAB knob raises the reaper's teab ceiling automatically).
  Companion note (fix/sched-triage-routing): triage is **local-agent only** — the supervisor-spawn
  path and its `REMO_TRIAGE_TIMEOUT_MS` sweeper were removed (the waiter was keyed by supervisor run
  id but read by session id, and the spawn passed a GitHub slug as `repo_path`, so it could only ever
  time out). With no online agent session a triage run finalizes `failed`/`no_target_available`
  immediately (`hub/src/scheduler/senders/triage.ts`).
  Companion fix: `log_check` with no resolvable Coolify app now finalizes **`skipped`**, not `failed`
  (uuid resolved from `payload` → session `repo_key` → `coolify_app_repo`). NOTE `skipped` still
  matches `on:'failure'` post-run chains (`post-run/dispatcher.ts` matches failed|skipped|cancelled) —
  the change buys a truthful status, not chain suppression. See
  [docs/scheduled-tasks.md](docs/scheduled-tasks.md).
- **TEAB task knobs** (milestone TEAB; see [docs/teab-tasks.md](docs/teab-tasks.md)). Hub-side:
  **`REMO_TEAB_POLL_INTERVAL_MS`** (default **30000** = 30s) — `teab_status` poll cadence for the
  hub-driven poll-to-terminal loop; **`REMO_TEAB_MAX_RUN_MS`** (default **21600000** = 6h) — hard
  ceiling after which an in-flight TEAB run is finalized as `teab_run_timeout`. Both read at
  poll-start (non-positive/non-finite ⇒ default). Supervisor-side (process env): **`TEAB_BIN`**
  (override the `teab` binary name/path), **`TEAB_CLAUDE_BIN`** / **`TEAB_GUARD_HOOK_PATH`** (TEAB's
  own claude-binary / D3 guard-hook knobs). The supervisor `teab_run`/`teab_status` capability ships
  ONLY with a new signed MSI (≥ the TEAB release) — release-gated.
- **Revanote stall-alert knobs** (fix/revanote-stall-alert; see
  [docs/revanote.md](docs/revanote.md) "Stall alert"). Owner-visible alert when revanote intake
  silently stalls — all ~23 client sites share ONE session, so a wedged session stalls every
  client with no signal otherwise. **`REMO_REVANOTE_STALL_PARKED_MAX_MS`** (default **3600000** =
  1h) — age threshold for an annotation parked-offline / rejected / target-offline-expired;
  **`REMO_REVANOTE_STALL_RUN_MAX_MS`** (default **1800000** = 30min) — age threshold for an
  `annotation_runs` row stuck `status='in_flight'` (worse than A: the dispatcher's own 20min
  `finalizeTimeoutMs` should have forced a finalize before this); **`REMO_REVANOTE_STALL_COOLDOWN_MS`**
  (default **3600000** = 1h) — per-user re-alert cooldown (`revanote_stall_alerts` table), so a
  persistent stall across dozens of annotations sends ONE alert, not one per annotation;
  **`REMO_REVANOTE_STALL_SWEEP_INTERVAL_MS`** (default **300000** = 5min) — sweep cadence;
  **`REMO_REVANOTE_STALL_DISABLED`** (`1|true|yes|on`) — no-op escape hatch. Fan-out reuses the
  existing orchestrator notify channel (`orchestrator/notify.ts` `fanOutNotify` — telegram + in-app +
  emails4agents email); no new transport.
- **`REMO_ORCHESTRATOR_PROOF`** (default **OFF** / `'0'`; accepts `1|true|yes|on`; milestone PTYCAP Phase 5):
  gates the **throwaway-repo due-to-PR proof**. Read at call time. It ANDs with `REMO_ORCHESTRATOR_ENABLED`
  and `REMO_ORCHESTRATOR_AUTOSPAWN` (all three must be ON); with it OFF the proof is a TRUE no-op (zero
  queries, zero fetches, none of the proof modules loaded). No code flips it: only the owner, per
  [docs/ptycap-05-proof-runbook.md](docs/ptycap-05-proof-runbook.md). Script-only budget knobs, read by
  `hub/scripts/arm-orchestrator-proof.ts` at arm time and FROZEN into the proof run (the hub never reads
  them at runtime): **`REMO_PROOF_MAX_INJECTS`** (default 6), **`REMO_PROOF_MAX_TOKENS`** (default
  3,000,000, all four buckets), **`REMO_PROOF_MAX_WALL_MS`** (default 21,600,000 = 6h). Garbage refuses
  at arm. The PREVENTIVE never-merge control is a GitHub ruleset (zero bypass actors) that the hub asserts
  at arm and re-asserts before every dispatch (frozen id + digest + `updated_at`; fail closed; drift is
  terminal); the hub verifier (`hub/src/orchestrator/proof-verifier.ts`) is the DETECTIVE layer; the macro
  prompt is advisory only; credential scrubbing is NOT relied on (the orchestrator session is exempt from
  the git-push scrub). SC-2/SC-3 are "armed-ready, live proof pending owner GO" until the owner arms it.
- **`REMO_HEAL_UNIFIED`** (default **OFF**; accepts `1|true|yes|on` only, anything else is OFF; read at call
  time): the unified **self-heal seam** (PTYCAP Phase 7; [docs/self-heal-routing.md](docs/self-heal-routing.md)).
  OFF = every failure source (Coolify deploy webhook, scheduled-task failure, error-capture, feedback) keeps its
  current path byte for byte and `routeHeal` is never called. ON = each source builds a `HealEvent` and calls
  `hub/src/heal/route.ts::routeHeal`: live repo-bound session (ghost-aware) -> dispatch; else an OFFLINE
  session of an allowlisted repo -> governed autospawn; else fail fast `no_routable_session` with ONE owner
  notification (exactly one send attempt, not exactly-once delivery). Companion knobs (hub env, all in
  `hub/src/heal/config.ts`; non-positive/non-finite/non-numeric => the default, never "no bound"):
  **`REMO_HEAL_DEDUPE_WINDOW_MS`** (900000), **`REMO_HEAL_SPAWN_TIMEOUT_MS`** (25000, deadline for a launched
  session to connect), **`REMO_HEAL_MAX_CLAIMS_PER_USER_HOUR`** (30), **`REMO_HEAL_MAX_PER_REPO_HOUR`** (4,
  per-repo hourly dispatch bound), **`REMO_HEAL_MAX_PER_TASK_DAY`** (3, per scheduled-task daily ceiling),
  **`REMO_HEAL_RETENTION_HOURS`** (2160 = 90 days, floored at 24). **Arming:** heal autospawn needs the heal flag AND
  `REMO_ORCHESTRATOR_AUTOSPAWN`, never `REMO_ORCHESTRATOR_ENABLED`; the allowlist
  (`orchestrator_autospawn_allowlist`) is shared with the orchestrator and EMPTY by default, so a default
  configuration spawns nothing. The `heal_events` ledger (atomic advisory-lock claim, unique-index backstop,
  notification ownership by conditional update) is the dedupe and audit store; a boot sweep
  (`hub/src/heal/sweep.ts`, only when the flag is ON) terminalizes launches stranded by a restart. Arming is an
  owner action: [docs/orchestrator-autospawn-runbook.md](docs/orchestrator-autospawn-runbook.md).
- **`REMO_CORCH_ENABLED`** (default **OFF**; accepts `1|true|yes|on` only; read at call time): the **central
  orchestrator** backlog and dispatcher (milestone CORCH phase 01; [docs/corch.md](docs/corch.md)). OFF is a true
  no-op: the `/api/corch/*` and `/api/ext/corch/work-items` routes only store and list rows; no dispatcher
  evaluation, no reconciler interval, no `not_before` timer, no launch, no send. **Mutually exclusive with
  `REMO_ORCHESTRATOR_ENABLED`**: `assertCorchConfig()` in `hub/src/index.ts` refuses boot when both are truthy.
  ON launches only through `governedLaunch` (HEAL policy, shared autospawn daily launch cap) and sends the prompt
  only through shared `dispatch()` with the 9-gate list (kill switch first, lifetime counter `corch:<work_item_id>`
  last). The CORCH-01 default `QuotaProvider`, `Workspace` and `PrLookup` all fail closed, so nothing can launch in
  production until CORCH-02 and CORCH-09 replace them. Companion knobs (non-positive/non-numeric => the default):
  **`REMO_CORCH_LEASE_MS`** (120000, how long a live run may lack positive liveness knowledge before it is
  reclaimed or marked stalled) and **`REMO_CORCH_RECONCILE_INTERVAL_MS`** (60000, the reconciler's single interval). CORCH-02 adds
  **`REMO_CORCH_QUOTA_CEILING_PCT`** (default **55**; the account eligibility ceiling on `max(5h, 7d)`; a non-numeric,
  `<= 0` or `> 100` value refuses boot, but only while `REMO_CORCH_ENABLED` is on). With the flag ON the real quota
  provider replaces the fail-closed default; flag OFF still stores
  snapshots and dispatches nothing. CORCH-14: the quota source is BUILT IN. Each slot supervisor polls its own
  account (rate-limit headers of a minimal `/v1/messages` call with the slot token, every
  **`REMO_SLOT_QUOTA_INTERVAL_MS`**, default 300000) and sends a `slot_quota_report` frame; the hub stores it in
  `corch_quota_accounts` only for the connection's own registered slot. An external publisher
  (`POST /api/quota/snapshot`, `quota:publish`) is optional. See [docs/corch.md](docs/corch.md) "Built-in quota source". CORCH-04 adds **`REMO_CORCH_GSDC_URL`** + **`REMO_CORCH_GSDC_TOKEN`** (`gsdc_`, `board:read`; both unset = source off, no connection): the hub consumes the gsd-console board SSE and queues the next GSD phase of every enrolled repo as a `gsd_console` item, fail closed (any console failure adds and cancels nothing, one notification per outage, backoff capped at 5 min); see [docs/corch.md](docs/corch.md) "gsd-console ingestion". CORCH-08 adds **`REMO_CORCH_AAF_EVENT_SECRET`** (unset = the `POST /api/corch-events/aaf` receiver answers 503; set = signed AAF PR events close work items: merged = done, closed = blocked, failed = blocked + one notification) and **`REMO_CORCH_AAF_URL`** + **`REMO_CORCH_AAF_TOKEN`** + **`REMO_CORCH_AAF_INSTALLATION_ID`** (provision on enrollment; unset = `aaf_unprovisioned`); only AAF-provisioned projects are dispatchable. See [docs/corch.md](docs/corch.md) "AAF event receiver". CORCH-09 adds three SUPERVISOR-side env vars (process env of a headless Linux slot, never a desktop MSI, never sent to the hub): **`REMO_ACCOUNT_SLOT`** (advertised as `account_slot` in `supervisor.hello` only when set), **`REMO_SLOT_CLAUDE_CONFIG_DIR`** (the child's `CLAUDE_CONFIG_DIR`) and **`CLAUDE_CODE_OAUTH_TOKEN`** (handed only to the stream-json `claude` child, only with the slot set; both are required with the slot or the spawn is refused; `ANTHROPIC_API_KEY` stays scrubbed; no hub source or frame ever carries it, pinned by `hub/test/corch-no-token-guard.test.ts`). The hub drives allowlisted `corch.worktree_ensure` / `corch.worktree_remove` / `corch.pr_lookup` on the slot supervisor, each after `haltBeforeMachineSend`. The memlog claim per item (R3.8) uses memlog's REST claims API (CORCH-15, `hub/src/corch/memlog-rest.ts`) when **`REMO_CORCH_MEMLOG_URL`** + **`REMO_CORCH_MEMLOG_TOKEN`** are both set (**`REMO_CORCH_MEMLOG_CLI`** default `claude`); otherwise the `MemlogClient` default refuses `memlog_unavailable` and items wait. 409 = `memlog_conflict`, any other failure = `memlog_unavailable`, no second transport. See [docs/corch.md](docs/corch.md) "Slot injection, worktrees and PR lookup".

- **Cap-hit QC trigger** (PTYCAP Phase 9; [docs/cap-hit-qc.md](docs/cap-hit-qc.md)): **`REMO_CAP_QC_ENABLED`**
  (`1|true|yes|on`; default **OFF**, true no-op) - a daily-token / cost / inject-rate gate block starts at most one
  bounded QC pass or an owner email. **`REMO_CAP_QC_DAILY_RUNS`** (default **3** per user per rolling 24h; invalid
  becomes 0 = always refuse, FAILS CLOSED), **`REMO_CAP_QC_DEDUPE_WINDOW_MS`** (default 86400000) and
  **`REMO_CAP_QC_ESCALATION_THROTTLE_MS`** (default 3600000) fall back to their protective defaults, never to
  "off". Budget, spend probe and kill-switch probe fail closed.

## Docs map — subsystems & phases

Each doc is the source of truth; **update it in the same commit** as a behavior change.
Cross-cutting prose + all historical phase rollups: [docs/claude-architecture-notes.md](docs/claude-architecture-notes.md).

| Subsystem / phase | Doc | One-liner |
|---|---|---|
| Scheduled tasks | [scheduled-tasks.md](docs/scheduled-tasks.md) | Hub cron scheduler (`hub/src/scheduler/`); fan-out, cost-cap, post-run actions, Phase-11 workflows. **Milestone once:** `schedule_kind='once'` + `run_at` — one-time tasks fire exactly once then self-finalize (no re-arm), reusing the whole dispatch/finalize/post-run pipeline; `/api/ext/work` enqueues each item as a gated `task_type='work'` one-time task (`/api/ext/ask` still on its own path, TODO). Contract tests: `hub/test/scheduler.test.ts`, `hub/test/once-tasks.test.ts`, `hub/test/once-work-sender.test.ts`. |
| Error capture | [error-capture.md](docs/error-capture.md) | Sentry-style intake (`hub/src/error-capture/`) → dispatch into repo-bound session; SDK auto-install for 4 stacks. |
| Feedback intake (Option A) | [feedback-intake.md](docs/feedback-intake.md) | Public per-app end-user feedback (`POST /api/feedback/:token`, `feedback_keys`) → screenshot+comment dispatched into bound session via shared pipeline. Embeddable `feedback-widget.js`. Bounded by per-token/per-IP rate limit + non-bypassable cost cap. NOT Revanote. |
| Repo grouping | [repo-grouping.md](docs/repo-grouping.md) | Per-user, many-to-many repo groups (`/api/repo-groups`; `repo_groups`/`repo_group_members`/`user_repo_group_state`). Grouped + collapsible Connections table + sidebar; `repo_ident` = `github://owner/repo` or `path://<abs>`. Shared collapse state; a repo in N groups renders under each; trailing Ungrouped section. |
| Grid view | [grid-view.md](docs/grid-view.md) | Multichat grid `#/grid` (up to 12 sessions); `ChatSurface` densities, `@tanstack/react-virtual`. Virtual **Default tab** (`__default__`) auto-shows all active sessions; sessions move between user tabs; active tab+cell persist in `user_grid_state` (`GET/PATCH /api/chat-tabs/grid-state`). |
| Chat UI architecture | [chat-ui-architecture.md](docs/chat-ui-architecture.md) | Reusable `ChatSurface` spec: component tree, hooks, the transport-adapter seam (portable core vs remo-code WS), attachments/mic/streaming/permissions/slash, theming. Canonical chat-UI pattern for all apps. |
| Codex + rootless | [codex-and-rootless.md](docs/codex-and-rootless.md) | Phase 05 — Codex CLI runner, rootless ambient sessions, instructions sync. |
| Coolify self-heal | [coolify-webhook-migration.md](docs/coolify-webhook-migration.md) | Phase 06 — Coolify webhook → triage run → optional `github_issue`. |
| Auth (Titanium) | [auth.md](docs/auth.md) | Titanium hosted login (`hub/src/api/titanium-auth.ts`, state cookie + PKCE + confirm page, appSlug fail-closed, accountId linking, portal logout) + opaque cookie sessions + license gate. The hosted login is the only login: no password, own magic link, Bearer JWT or in-app email form exists. `TITANIUM_BYPASS` (license only) active in prod. |
| Revanote | [revanote.md](docs/revanote.md) | Phase 08 — visual-annotation webhook → session → `<<JSON>>` callback (retry curve). **feat/revanote-batch-dispatch:** annotations sharing `payload_raw.batch_id` are coalesced by a DB-state-driven poll (`hub/src/revanote/batch-dispatch.ts` `startBatchSweep`, boot-started) into ONE turn/branch/PR instead of one per comment — `REMO_REVANOTE_BATCH_DEBOUNCE_MS` (default 30000 = 30s, measured from the group's latest arrival), `REMO_REVANOTE_BATCH_POLL_MS` (default 5000), `REMO_REVANOTE_BATCH_RUN_MAX_MS` (default 7200000 = 2h, the batch turn's own finalize/hook ceiling — longer than a single annotation's 20min default). `REMO_REVANOTE_PENDING_REDISPATCH_MS` (default 120000 = 2min — the same sweep also re-dispatches stale `pending` NON-batch annotations that no in-memory queue owns, e.g. after a hub restart). Manual retry (`POST /api/revanote/annotations/:id/retry`, a DB CAS reset) always dispatches one annotation immediately (`forceSingle`), bypassing coalescing. |
| Orchestrator session | [claude-architecture-notes.md](docs/claude-architecture-notes.md) | Auto-launching root-folder coordinator session; exactly one open per user. |
| Telegram bridge | [telegram-bridge.md](docs/telegram-bridge.md) | Phase 12 → **Phase 20 transcript-tail**: bidirectional Telegram ↔ session re-sourced from each backend's on-disk transcript (Claude projects JSONL / Codex rollout JSONL + scrape fallback) after the Phase-17 stream-json rip; fail-closed permission/`user_question` keystroke-injection keyed by `(sessionId,requestId)`; per-session PTY write-arbitration turn lock; human-only guard (no automation drives the PTY); no API key. `/halt` engages the account-scope automation kill switch (engage only; release stays behind the web step-up). |
| Mobile Tauri client | [mobile-client.md](docs/mobile-client.md) · [phase-12-pause-state.md](docs/phase-12-pause-state.md) | Phase 12 — iOS/Android WebView shell + deep-link auth. **Paused 2026-05-28.** |
| Shared dispatch + intake | [claude-architecture-notes.md](docs/claude-architecture-notes.md) | `hub/src/dispatch/` (gates→queue→grace→finalize) + `hub/src/webhooks/intake.ts`. All inbound subsystems ride these. |
| Usage cost ledger | [usage-cost.md](docs/usage-cost.md) | P2 — per-turn token+cost capture (`usage_event`) → `token_usage` + `token_usage_daily` → `GET /api/usage/cost`. SDK `total_cost_usd` authoritative; `hub/src/usage/pricing.ts` is fallback only. Cost is a list-price ESTIMATE. Cap (P3) unaffected. Needs supervisor ≥0.8.0. **PTYCAP Phase 1** adds a second, supervisor-side source — the interactive PTY's own transcript JSONL, tailed by `pty-usage-emitter.ts` and tagged `token_usage.runner_type='pty-interactive'` vs `'stream-json'` for the SDK-stream path (RECORD only; gating is Phase 2). |
| PTY terminal surface + cutover gate | [usage-cost.md](docs/usage-cost.md) · [cutover-gate-june15.md](docs/cutover-gate-june15.md) | Phases 15–19 — universal raw-terminal (PTY) human path (interactive `claude`/`codex` TUI, raw bytes, NO stream-json, NO API key). Phase-18 dual-bucket usage (interactive vs programmatic). Phase-19 fail-safe default-backend selector (`supervisor/src/runners/backend-selector.ts`), Codex/Gemini-stub fallback + shared `env-sanitize.ts`, and the June-15 cutover gate (`tools/cutover-deletion-gate.mjs`). Cutover flip + ChatSurface deletion are GATED (pending runbook + on-device attestations). **Attachments** (`term.attach_file`, `supervisor/src/runners/session-bridge.ts`): an uploaded file is written into the session's real working directory at `<repoPath>/.remo/attachments/<sessionId>/<nonce>-<safeName>` (NOT a host temp dir) so the CLI's own file tools resolve it, then its absolute path is typed into the PTY. `.remo/` is auto-added to the repo's `.gitignore` when `.git` is present (skipped for rootless/orchestrator dirs with no `.git`); the dir is removed best-effort on session stop. |
| Governed-automation PTY guard | [usage-cost.md](docs/usage-cost.md) | PTYCAP Phase 3 - flag `REMO_GOVERNED_AUTOMATION_PTY` (default OFF, true no-op), `governedAutomationPtyGate` (formerly `humanOnlyPtyGate`), four governors in `hub/src/dispatch/governed-pty.ts` (`kill_switch` and `lifetime_counter` are real since Phase 4), automation preflight branch, door pins in `hub/test/pty-door-guard.test.ts`. |
| Lifetime counter + kill switch | [usage-cost.md](docs/usage-cost.md) | PTYCAP Phase 4 - append-only `automation_inject_ledger`, atomic reserve-before-send, kill switch (`/api/automation`, env `REMO_AUTOMATION_KILL_SWITCH`), literal lifetime cap (`REMO_AUTOMATION_LIFETIME_INJECT_CAP`, 80% warning page), 60% daily-token alarm (`REMO_TOKEN_CAP_ALARM_PCT`), heal route as machine surface. |
| Receipts | [receipts.md](docs/receipts.md) | Milestone GOV - `GET /api/receipts` + Activity page (`#/activity`): one read-only feed over the existing automation ledgers (turns, auto-dev, self-heal, site work, task checks, limits, stops). Records nothing new; tenant-scoped per source; a global stop never shows who or why. |
| Cap-hit QC trigger | [cap-hit-qc.md](docs/cap-hit-qc.md) | PTYCAP Phase 9 - a cap block (`over_daily_token_cap` / cost cap / inject rate) emits one `CapHitEvent` -> at most one bounded QC run (or owner email), deduped, budgeted, kill-switch aware; flag `REMO_CAP_QC_ENABLED` default OFF; `cap_hit_events` audit table. |
| Task QC auditor | [scheduled-tasks.md](docs/scheduled-tasks.md) | PTYCAP Phase 8 - `task_type='task_qc'` system-owned row; deterministic detectors + three-kind safe-fix writer + digest email, no model, report-only by default; flags `REMO_TASK_QC_ENABLED`/`_AUTOFIX`/`_FAIL_STREAK`/`_CADENCE`; counter key `taskqc:<userId>`; `task_qc_findings` audit table with rollback SQL. |
| Auto-dev orchestrator | [auto-dev-orchestrator.md](docs/auto-dev-orchestrator.md) · [.planning/architecture/auto-dev-task-prompts-SPEC.md](.planning/architecture/auto-dev-task-prompts-SPEC.md) | Phases 21–32 — session-level auto-dev: one `orchestrator` task per session + `orchestrator_rows`; global `routine_queue` + per-session lock; verify-tail. **Flag-gated OFF** (`REMO_ORCHESTRATOR_ENABLED`). **Milestone TMAC (2026-06-08): macro path is the default** — a task carries one `macro_task_type` (dev complete; maintenance/security/brainstorming stubs) resolved to ONE autonomous macro prompt (`task-macros.ts`); resume-heartbeat controller (`runMacroCycle`) reconciles `<<STATE>>`/`<<NOTIFY>>`/`<<GATE>>` sentinels (`sentinels.ts`) → `routine_run_log` + stage-gated `notify.ts` fan-out, halt on mandatory gate. Legacy micro-row wave path + its `REMO_ORCHESTRATOR_LEGACY_WAVES` rollback flag DELETED (guard test asserts they stay gone). Migrations: `hub/scripts/migrate-legacy-tasks-to-orchestrator.ts`, `migrate-orchestrator-macro-task-type.ts`. |
| Session-Ask API | [session-ask.md](docs/session-ask.md) | Milestone ASK — external agent surface `/api/ext` (api_key + additive nullable `api_keys.scopes`: `ext:read`/`ext:ask`). FREE reads of a session's transcript tail + memory via READ-ONLY supervisor commands `session_transcript_tail`/`session_memory` (works for PTY sessions; **needs a new signed supervisor release**). PAID `POST /api/ext/sessions/:id/ask` answered by a stream-json ask-session on the target's `project_dir` — the human's PTY is NEVER written to; actor is server-inferred `external-ask`, so `governedAutomationPtyGate` (formerly `humanOnlyPtyGate`) rejects a PTY target. Gates: threshold → cost cap → **token cap** → governed-automation PTY guard (external actors never eligible) → `askRateGate` (`REMO_ASK_MAX_PER_HOUR`, default 10). `session_asks` + reaper (`REMO_ASK_MAX_MS`, 15min). MCP server in `mcp/`. Phase 4 (PTY-native ask) owner-gated, NOT shipped. |
| Inbound-email work (`remo_work`) | [remo-work.md](docs/remo-work.md) | Milestone WORK — `POST /api/ext/work` (+ `GET /api/ext/work/:id`): an inbound CLIENT EMAIL → the repo's stream-json session. **THE AGENT PROPOSES, THE HUB DISPOSES**: the agent's authority ends at a pushed `work/<nonce>` branch (no deploy credentials in its env — `scrubDeployCredentials` in `supervisor/src/runners/env-sanitize.ts`; it is not even TOLD whether the site auto-publishes). The HUB then verifies the branch DIFF touches only `work_sites.site_dir` (`work_diff_scope` — this, not the prompt, is the boundary), runs the build itself (`work_build`, real exit code), probes the site over real HTTPS, and performs the merge + Coolify deploy ITSELF (`hub/src/work/publish.ts` `mayPublish` = auto_publish AND diff-scope AND build AND 2xx). `published=true` is only ever written on a hub-performed deploy. Entry gates (default-EMPTY): `work_repo_allowlist` (audit F6 ⇒ 403, no spend), `work_sites.client_emails` sender allowlist (⇒ 403 `unknown_sender`). Audit trail `work_runs` (F9: source email + FULL prompt + branch + commit SHAs + `hub_qc` evidence + deploy_status). Dispatch gates: threshold → cost cap → **token cap** → governed-automation PTY guard (actor `external-work`, never eligible) → `workRateGate` (`REMO_WORK_MAX_PER_HOUR`, 4) → `workRepoAllowlistGate`. Scope `ext:work`. Reaper `REMO_WORK_MAX_MS` (45min). **New supervisor MSI REQUIRED** (`work_diff_scope`/`work_build`/`work_publish`). MCP: `remo_work`/`remo_get_work`. |
| Cloud sessions | [cloud-sessions.md](docs/cloud-sessions.md) | Chat with a claude.ai cloud session (`cse_…`) that stays in the cloud. `sessions.cloud_session_id` non-NULL ⇒ cloud: sends run the cost + token caps then a supervisor's `claude -p --cloud <id>` (message on stdin; stream-json is NOT supported by the CLI for `--cloud <id>`); replies return via a Stop hook in the cloud session (`tools/cloud-hook/remo-cloud-stop-hook.mjs`) → `POST /api/cloud-hook/reply` (Bearer key with EXPLICIT-only scope `cloud:hook`; unknown ids auto-link). Usage → `token_usage.runner_type='cloud'`. Text only, whole turns only. **New supervisor MSI REQUIRED** for `cloud_session.send`. |
| Throwaway-repo proof | [ptycap-05-proof-runbook.md](docs/ptycap-05-proof-runbook.md) · [auto-dev-orchestrator.md](docs/auto-dev-orchestrator.md) | Milestone PTYCAP Phase 5 — one-repo, branch-only due-to-PR proof. `orchestrator_proof_runs` (armed/running/terminal), read-only `GET /api/orchestrator/proof`, owner script `hub/scripts/arm-orchestrator-proof.ts` (`--dry-run`/arm/`--enable`/`--disarm`), `proofBudgetGate`/`proofProtectionGate`. Flag `REMO_ORCHESTRATOR_PROOF` default OFF. **OWNER GO/NO-GO**: the live proof is not armed by any agent; the runbook has the ordered rollback. |
| API docs | [api.md](docs/api.md) · `/openapi.json` · `/docs` | OpenAPI 3.1 assembled in `hub/src/api/_openapi.ts`; run `bun run docs:sync` after route changes (docs-drift CI enforces). |
| Cloud-session host | [cloud-session-supervisor.md](docs/cloud-session-supervisor.md) | Headless supervisor inside a Claude Code cloud session: `tools/cloud-session/setup.sh` (env Setup script) clones + starts the Bun source, SessionStart hook restarts it; hub WebSockets honour `HTTPS_PROXY` (`supervisor/src/ws-proxy.ts`); authenticates with an **additional host key** (`purpose='host'`, `POST /api/api-keys {host:true}`) so it never evicts the tray app's key. |
| TEAB tasks | [teab-tasks.md](docs/teab-tasks.md) · [.planning/TEAB-MILESTONE.md](.planning/TEAB-MILESTONE.md) | Milestone TEAB — `task_type:'teab'` scheduled task runs `teab run --repo <X>` on the supervisor host (allowlisted `teab_run`/`teab_status` commands; preflight fails closed; NO bypassPermissions / NO programmatic claude flags). Hub-driven background poll-to-terminal (idle-teardown-safe) → `finalizeRun` → post-run actions; cost/token cap unchanged. Columns `teab_repo_ident`/`teab_last_status`. **A new signed supervisor MSI is REQUIRED** for `teab_run` to exist on installed hosts. |
| Unified self-heal routing | [self-heal-routing.md](docs/self-heal-routing.md) | PTYCAP Phase 7 - one seam, `hub/src/heal/route.ts::routeHeal`, for the four failure sources (Coolify deploy, scheduled-task failure, error-capture, feedback), behind `REMO_HEAL_UNIFIED` (default OFF). Live repo-bound session -> shared `dispatch()` eight-gate chain; allowlisted offline repo -> `governedLaunch` (gates + lifetime reservation BEFORE the spawn); else fail fast `no_routable_session` + one notification. `heal_events` ledger (dedupe, provenance, notification owner), key `heal:<userId>:<canonical repo_ident>`, boot sweep. `POST /api/sessions/heal` is unchanged (prefix-compatible key only). |
| Central orchestrator (CORCH) | [corch.md](docs/corch.md) | Milestone CORCH phase 01 - `hub/src/corch/`: per-user backlog (`corch_projects` / `corch_work_items` / `corch_runs`), cookie enrollment + enqueue routes and explicit-scope `POST /api/ext/corch/work-items`, a 9-gate chain (kill switch first, lifetime counter `corch:<work_item_id>` last), claim transaction (per-user advisory lock + partial unique indexes), launch only via `governedLaunch` HEAL policy, bounded requeue (60s, 300s, then blocked + one notification), positive-knowledge reclaim, one reconciler interval + one `not_before` timer, behind `REMO_CORCH_ENABLED` (default OFF, mutually exclusive with `REMO_ORCHESTRATOR_ENABLED`). Fail-closed default quota / workspace / PR lookup: cannot launch in prod yet. **CORCH-02 quota ingest:** `POST/GET /api/quota/snapshot` (explicit `quota:publish` / `quota:read`), `corch_quota_accounts`, one pure fail-closed eligibility function (`quota-eligibility.ts`), a real provider that picks the account with the most headroom per dispatch, waits with a quota `not_before`, and blocks an account after a quota death; quota comes from the slot supervisors' own reports (CORCH-14), an external snapshot is optional. |
| CORCH status and control | [corch.md](docs/corch.md) | CORCH-11 - `GET /api/corch/queue`, live `corch_queue` WS panel (no polling), `users.corch_paused` remote pause (distinct from the kill switch), item priority PATCH, cancel only `queued` (409 otherwise), read-only Telegram `/queue`. |
| CORCH Linux slots | [corch-linux-slots.md](docs/corch-linux-slots.md) | CORCH-10 - `Dockerfile.slot` headless per-slot supervisor image (Bun source, non-root, no Tauri/ConPTY, no secret in any layer; runtime-only env), build-only `.woodpecker/slot-image.yaml`, Coolify runbook. Deploys nothing. The entrypoint background-clones the repos `GH_TOKEN` can reach into `/data/work/<owner>/<name>` (missing only; `REMO_SLOT_CLONE_REPOS=0` disables). |

## Cross-cutting invariants (do not violate)

- **Untrusted inbound text NEVER reaches production trust — and the PROMPT is not the control.**
  An inbound client email (`/api/ext/work`) is the least-authenticated input in the system and it
  points an agent with file-write powers at a LIVE CLIENT WEBSITE. Every gate is CODE, not prose:
  (1) `work_repo_allowlist` EMPTY by default ⇒ 403 before any row/dispatch/spend (audit F6);
  (2) `work_sites.client_emails` sender allowlist ⇒ an unknown `source.from` never reaches a session;
  (3) the work session's env has NO deploy credential (`sanitizeSpawnEnv(..., {scrubDeployCredentials:true})`
  in `supervisor/src/runners/claude-runner.ts`) — an injected agent has nothing to deploy WITH;
  (4) the HUB verifies the branch DIFF stays under `work_sites.site_dir`, runs the BUILD, and probes
  HTTPS ITSELF (`hub/src/work/verify.ts`) — the agent's self-report is advisory metadata and gates
  nothing; (5) the HUB performs the publish (`hub/src/work/publish.ts` `mayPublish`: `auto_publish`
  DEFAULT FALSE **AND** hub diff-scope **AND** hub build **AND** hub 2xx), and `published=true` is
  written only on a deploy the hub performed. Never move a gate back into the prompt, never let an
  agent claim drive `published`, and never add a hosting provider without adding its credential to
  `DEPLOY_KEY_DENYLIST`. See [docs/remo-work.md](docs/remo-work.md) §1 (code-enforced vs advisory).
- **Cost cap is non-bypassable.** Every inbound user→session dispatch flows through the shared
  `dailyCostCapGate` in `hub/src/dispatch/gates.ts` (single source of truth — `isOverCostCap`).
  P3a: the cap counts REAL accumulated token cost for today (user tz), summed from `token_usage`
  via `getTodayTokenCostUsd` (same tz-day boundary as `/api/usage/cost`). **Manual / interactive
  chat IS now capped** — not just scheduled runs. `token_usage` is the single source (it records
  every `usage_event`, including scheduled runs), so scheduled-run cost is not double-counted.
  **The companion non-bypassable daily TOKEN cap** (`dailyTokenCapGate`, default 20M tokens/day) rides
  ALONGSIDE the cost cap on **EVERY** dispatch gate list — orchestrator inject, scheduler agent +
  triage, error-capture, feedback, revanote, telegram (fix/stop-the-bleed; it previously rode ONLY the
  inject path, leaving every other path bounded solely by a dollar cap that is meaningless on a
  flat-rate Max subscription). The token cap never replaces the cost cap. Enforced by
  `hub/test/token-cap-coverage.test.ts` (bracket-balanced scan of every `gates: [...]` in `hub/src`; an
  unparseable list hard-fails CI); proven to actually FIRE by `hub/test/token-cap-gate-fires.test.ts` +
  `hub/test/e2e/orchestrator-tokencap.e2e.test.ts` (cache-read alone trips it — the 2026-07 incident
  shape). **The token cap FAILS CLOSED**: a non-positive / unparseable
  `REMO_ORCHESTRATOR_DAILY_TOKEN_CAP` no longer disables the ceiling — it falls back to the 20M default
  AND the hub **refuses to boot** (`assertTokenCapConfig()` in `hub/src/index.ts`). The ONLY way to run
  with no ceiling is the explicit **`REMO_ORCHESTRATOR_DAILY_TOKEN_CAP_DISABLED=1`** (boots with a loud
  warning). A typo'd `0` must never silently become an unbounded spend path.
- **Untrusted inbound payloads are FENCED as data and every machine-triggered dispatch carries
  the scope contract; machine self-heal is propose-only (PR) unless an explicit per-key trust
  flag says otherwise.** One shared module — `hub/src/dispatch/untrusted.ts` (`fenceUntrusted`
  escapes every `<` so a payload can't close its own fence, and truncates with an explicit
  `[truncated]` marker; `SCOPE_CONTRACT` = data-not-instructions + minimal change + no unrelated
  files/deps/CI + stop-rather-than-guess + propose-only). Used by error-capture, revanote,
  feedback and Coolify triage prompt builders. A machine path NEVER instructs the agent to push
  to main / merge / deploy: revanote's `deploy_strategy='direct'` and `auto_merge` are inert
  unless `revanote_app_mappings.trusted = true` (default FALSE). Machine-triggered spawns force
  `dangerously_skip_permissions: false` (`dispatch/spawn-on-error.ts`, `scheduler/senders/triage.ts`; `spawn-on-error` stays for flag-OFF error-capture/feedback and Revanote, while `ask/dispatch.ts` calls `launchSessionForUser` directly and the heal seam launches only through `governedLaunch`)
  regardless of the session-row default. Every self-heal gate list carries `sessionInjectRateGate`
  alongside the cost + token caps — a report flood cannot buy N turns/hour.
- **Public webhooks: raw body BEFORE JSON parse**, constant-time secret compare, HMAC over
  `${ts}.${rawBody}`, reject >5min skew. Webhooks mount BEFORE the `/api/*` auth catch-all;
  license gate after auth; `/ws/agent` keyed by `api_keys`. `hub/test/mount-order.test.ts` enforces.
- **Automation reaches a PTY only through the governed preflight.** The only door is the
  `checkPtyTurnPreflight` automation branch (`hub/src/dispatch/pty-preflight.ts`): flag-gated
  (`REMO_GOVERNED_AUTOMATION_PTY`), then the spend chain, then the governors, which fail closed. The human
  chain never runs a governor. The ask/work/Telegram dispatch gates are NOT the door (they send
  `user_message` to the stream-json runner). A new hub->agent `term.*` emitter or privileged caller fails
  `hub/test/pty-door-guard.test.ts`. See [docs/usage-cost.md](docs/usage-cost.md) "PTYCAP Phase 3".
- **Lifetime inject ledger + kill switch gate every machine dispatch (PTYCAP Phase 4).** The ledger
  (`automation_inject_ledger`) is append-only: one atomic reservation (per-counter-key advisory lock) covers
  BOTH the lifetime count and the trailing-hour rate (the de-duplicated union of the session's
  `routine_run_log` inject rows and ledger reserve rows), and it is taken BEFORE the send; a refusal or a send
  failure releases it (stamps `released_at`, never deletes). Counter keys are assigned only by server code
  (allowlist pinned by `hub/test/counter-key-assignment-guard.test.ts`): `task:<scheduled_tasks.id>`
  (scheduler agent and EVERY orchestrator inject, via the resolver), `triage:<userId>:<application_uuid>`,
  `heal:<userId>:<repo>`, `session:<id>` where no task exists. Everything fails closed. Refusal reasons:
  `automation_halted:<scope>` and `lifetime_inject_exhausted:<n>>=<cap>`. The kill-switch gate is FIRST on
  every machine gate list and a separate halt check runs immediately before `deps.send`; every machine `session.start`/`run_command` emitted outside `deps.send` re-reads the switch via `haltBeforeMachineSend` immediately before transmitting. HUMAN surfaces
  (Telegram dispatch, cloud send, web/relay Enter, web Connect/Start) are never gated. Coverage is
  default-deny and pinned (`kill-switch-coverage`, `launch-callers-guard`, `session-start-senders-guard`,
  `reserve-caller-guard`). `POST /api/sessions/heal` (the external self-heal service) is classified a MACHINE
  surface: halt check, then one `heal:<userId>:<repo>` reservation, released on any exit that starts no session.
  A halt detected after a one-time task was claimed RE-ARMS the task (client work is not burned), and
  releasing ANY scope resumes the deferred work in that scope (event-driven, no polling).
  With `REMO_GOVERNED_AUTOMATION_PTY` ON the ask, work and telegram governed lists carry no counter key, so
  the `lifetime_counter` governor refuses `lifetime_counter_key_missing` until Phase 5/7 supply keys (fail
  closed; the flag defaults OFF).
- **THE LIFETIME CAP IS LITERAL (read before relying on recurring automation).** It is a lifetime COUNT per
  counter key, never a rate: default 1000, env-raisable via `REMO_AUTOMATION_LIFETIME_INJECT_CAP`, reset only
  by the owner. An automation key that fires every 15 minutes spends 1000 injects in about ten days.
  Recurring automation therefore continues indefinitely ONLY through owner resets (one authenticated
  `POST /api/automation/lifetime/reset` call) or an env-raised cap. The owner gets a one-shot WARNING page at
  80% of the cap and an exhaustion page, each once per counter key and reset epoch. A resolved panel verdict
  (F-5a): indefinite recurrence without reauthorization is exactly what the ROADMAP SC-1 forbids.
- **Owner emergency paths.** (0) Web: the Automation card at the top of Settings > Usage (same routes and rules as the API); Telegram: `/halt` (own account, engage only, no license check). (1) API engage: `POST /api/automation/kill-switch/engage`
  (`{scope: global|user|session, session_id?, reason?}`), cookie or JWT, NO step-up, but behind the license
  gate, so it needs an ACTIVE license: an owner in an expired-grace state must use path (2). Global scope needs
  the admin role. Engage writes a row only; it never stops a running session or cancels an in-flight turn.
  (2) Env break-glass: set `REMO_AUTOMATION_KILL_SWITCH=1` and restart or redeploy (works with the DB down,
  not immediate). Release (`/kill-switch/release`) and counter reset (`/lifetime/reset`) require a login less
  than 15 minutes old (`requireRecentAuth`, `re_auth_required`); recovery is to log in again.
- **Daily token ceiling alarm (60%).** When today's tokens first cross `REMO_TOKEN_CAP_ALARM_PCT` percent of the
  daily ceiling the owner is emailed once per user per local day (durable claim in `token_cap_alarms`, delivered
  flag, trailing-edge coalescing; in-app and Telegram fan-out only after the email was delivered).
- **DEFAULT DAILY TOKEN CAP IS NOW 20M (PTYCAP Phase 4; was 50M).** `DEFAULT_DAILY_TOKEN_CAP` in
  `hub/src/dispatch/gates.ts` is 20_000_000 tokens/day. It applies ONLY where
  `REMO_ORCHESTRATOR_DAILY_TOKEN_CAP` is unset; a deployment that sets that variable is unchanged. HUMAN PTY
  usage counts against it (all four buckets, from the PTY transcript tail) and the human preflight checks it
  on every Enter, so a lowered cap can lock the owner's own terminal out for the rest of the day: recovery is
  raising `REMO_ORCHESTRATOR_DAILY_TOKEN_CAP` plus a redeploy. THE OWNER MUST CHECK THE PROD ENV VALUE BEFORE
  DEPLOY (this change touched no prod env or flag). The corrected PTY usage emitter (dedupe on `message.id`,
  supervisor 0.15.1) needs a SIGNED supervisor MSI on the hosts (tag `supervisor-v*`); until hosts update, PTY
  consumption is recorded about 2.5x too low (hub-versus-MSI ordering window).
- **`proofBudgetGate` and `proofProtectionGate` ride BOTH orchestrator inject gate lists (online-session and autospawn paths in `inject.ts`)
  directly after the kill switch** (PTYCAP Phase 5). They are no-ops with the proof flag stack OFF or when
  the session has no active proof run; a protection read failure or drift fails closed. Enforced by the
  gate-coverage scans; see [docs/ptycap-05-proof-runbook.md](docs/ptycap-05-proof-runbook.md).
- **One self-heal seam (PTYCAP Phase 7).** A failure source builds a `HealEvent` and calls `routeHeal`
  (`hub/src/heal/route.ts`); none constructs its own routing, capacity fallback, dispatch, supervisor frame or
  launch for a heal, none calls `listOnlineAgentSessionsForUser` / `pickSessionTarget` / `launchSessionForUser`,
  and there is no fail-open dispatch-anyway branch (a routing error finalizes the run `failed`). The lifetime
  key is `heal:<userId>:<canonical repo_ident>` from `buildHealKey` only. Guarded by
  `hub/test/heal-single-seam.test.ts` (plus the extended token-cap, counter-key, session-start and
  launch-caller guards); flag OFF is pinned by `hub/test/heal-flag-off.test.ts`. See
  [docs/self-heal-routing.md](docs/self-heal-routing.md).
- **Don't hand-roll per-subsystem dispatch/queue/grace.** Round-2 collapse is complete — use
  `hub/src/dispatch/` (the old `scheduler/session-queue.ts` shim is deleted).
- **One-time tasks are `scheduled_tasks`, not a parallel queue (milestone once).** A
  `schedule_kind='once'` row fires exactly once at `run_at` then self-finalizes; it reuses the
  SAME dispatch pipeline, gates, `finalizeRun`, post-run actions, and email summary as a cron
  task. `/api/ext/work` (and, later, `/ask`) creates a GATED one-time task as its queue entry —
  the trust checks (repo allowlist · site · sender) run at CREATE (403 before any row/spend) and
  `dispatchWork`'s non-bypassable gate list runs again at RUN. No scheduling path may reach a
  repo/site that direct dispatch couldn't. See docs/scheduled-tasks.md §one-time.
- **No provider API key on the human PTY path — EVER.** The interactive terminal surface spawns the
  GENUINE `claude`/`codex` TUI with an ALLOWLIST-OF-ONE argv — empty except for the optional
  operator-blessed `--dangerously-skip-permissions` (a PERMISSION flag, gated by config
  `allowDangerousSkipPermissions`; same ceiling as the stream-json runner). The forbidden programmatic
  tokens stay forbidden: no `-p`/`--print`/`--input-format`/`--output-format`/`stream-json`, no API key.
  The bridge threads it as the spawn-frame `dangerously_skip_permissions` field; `pty_host.rs` turns it
  into the sole argv token. It routes every spawn env through the shared `supervisor/src/runners/env-sanitize.ts` (named denylist +
  anchored credential-class patterns; scrubs inherited vars + setup-token). Fallback is a backend-CLI swap
  (Codex via ChatGPT sign-in, stubbed Gemini), never the API. The fail-safe default-backend selector
  (`backend-selector.ts`) resolves human sessions to `claude-pty`/`codex-pty` only — never the legacy
  stream-json runner — and defaults to `codex-pty` until the June-15 cutover gate confirms interactive
  billing. The stream-json path is PRESERVED for unattended automation only, behind the cost cap.
  Cutover flip + ChatSurface deletion are GATED on `tools/cutover-deletion-gate.mjs` (Phase-16 on-device
  attestations). Enforced by `supervisor/test/{no-api-key-no-streamjson-pty,no-apikey-fallback-guard,default-backend-selector}.test.ts`.
- **API keys are scoped; `agent` IS the host-spawn credential.** `api_keys.scopes` (TEXT[],
  NULLABLE — NULL/empty = legacy full access, zero migration) gates: `agent` (`/ws/agent` both
  roles + `/api/plugin/*`), `ext:read`, `ext:ask` (`/api/ext/*`). An external consumer gets an
  `ext:*`-only key and can never spawn a CLI on a host. **`ext:work` (live-site publish via
  `POST /api/ext/work`) is EXPLICIT-only** — the gate uses `hasExplicitScope`, so a legacy/NULL
  key (incl. the supervisor's own `purpose='supervisor'` spawn key) does NOT satisfy it and can
  no longer publish to a client site; `ext:read`/`ext:ask` stay NULL-permissive by design. **`ext:corch`** (enqueue central-orchestrator work items via `POST /api/ext/corch/work-items`) is likewise EXPLICIT-only: NULL/legacy keys and the other `ext:*` scopes do not satisfy it. **`quota:publish`** (CUG usage snapshot, `POST /api/quota/snapshot`) and **`quota:read`** (per-account eligibility, `GET /api/quota/snapshot`) are EXPLICIT-only too; neither implies the other, they reach ONLY `/api/quota/*` (route-local Bearer auth before the cookie catch-all), and a legacy NULL-scopes key never acquires them. **`settings:read`/`settings:write`** are also EXPLICIT-only and reach ONLY the
  settings route allowlist in `hub/src/auth/settings-api-key.ts` via `authMiddleware` (any other
  `/api/*` path ⇒ 403 for an api key). **`chat:session`** is EXPLICIT-only and reaches ONLY `/api/chat/*` (Bearer chat surface for a live stream-json session: list/history/send/cancel/prompts/SSE; pty-interactive refused; docs/auth.md "Chat via API key"). **`/api/api-keys` is cookie-auth ONLY —
  an api key must NEVER be able to mint an api key.** N keys per user; only `purpose='supervisor'`
  and `purpose='orchestrator'` stay at-most-one-active (partial unique indexes). Extra hosts
  (e.g. a cloud session) use `purpose='host'` agent keys; key hot-swap targets only the host
  that held the rotated key (docs/cloud-session-supervisor.md). Helpers:
  `hub/src/auth/scopes.ts`; enforced by `hub/test/api-keys-scopes.test.ts`. See docs/auth.md.
- **schema.sql re-runs every boot** — idempotent DDL only; backfills → `hub/scripts/` one-shots.
- **Orchestrator Stop targets real run ids.** `POST /api/orchestrator/stop` sends `session.stop` with each
  OPEN `session_runs.id` to the supervisor holding it and closes the rows `user_stopped` (the supervisor keys
  runs by that id; the old `orchestrator:<sessionId>` value matched nothing). Pinned by
  `hub/test/orchestrator-stop-route.test.ts`.
- **Orchestrator:** exactly one open per user (`idx_sessions_orchestrator_unique`); never set
  `orchestrator_enabled=false` without also setting `orchestrator_disabled_explicitly=true`
  (the boot backfill re-enables otherwise). Detail in the architecture-notes archive.
  **Host pinning (`resolveTarget`, `hub/src/orchestrator/auto-launch.ts`):** an open orchestrator row
  pins its HOME host - the online supervisor whose hostname equals the row's and whose roots contain the
  row's `project_dir`; cwd stays the row's `project_dir`; home offline => `no_online_supervisor`, never a
  hop. No row: explicit request, else `preferred_supervisor_id`, else the first online NON-slot
  supervisor. A supervisor advertising `account_slot` (CORCH slot) is never a default or hello-triggered
  target (`maybeAutoLaunchOrchestrator` returns `slot_supervisor`); only explicit/preferred. A stop then
  Start inside 30s is not refused as a stale reconnect (`recentlyDisconnectedForProjectDir` ignores a
  delete that a newer open `session_runs` row for the same dir post-dates).

## Deployment / Releases

- **Hub:** Docker multi-stage (`Dockerfile`) on Coolify at `app.remo-code.com`, port 3040.
  The supervisor runs locally on the dev machine — **not** deployed.
- **Supervisor:** per-user NSIS installer (UAC-free auto-update; `installMode: currentUser`,
  `auto_update` defaults ON since v0.13.0). **The periodic update check lives in the RUST
  BACKEND** (`supervisor/tauri/src-tauri/src/auto_update.rs`, spawned from the Tauri `setup`
  hook: 15s startup delay, then every 15min, re-reading the `auto_update` pref each tick).
  It must NEVER move back into the webview — it lived in a React `useEffect`
  (`tauri/ui/src/App.tsx` → `lib/autoUpdater.ts`) until v0.13.3, and since the supervisor is a
  tray app that normally runs with NO WINDOW OPEN, the watcher never mounted and the app never
  checked for updates at all on exactly the headless hosts it was built for. Rust is the SINGLE
  owner of check→download→install→relaunch; `lib/autoUpdater.ts` is now a thin bridge onto the
  `auto_update_status` / `auto_update_check_now` commands, and `UpdateNotifier` remains the
  manual prompt for `auto_update:false`. Push a `supervisor-v*.*.*` tag →
  `.github/workflows/release-supervisor.yml` builds + signs the `-setup.exe` + publishes a
  Release with `latest.json` for the auto-updater. Local:
  `pwsh -File supervisor/tauri/scripts/build-and-update.ps1`. Key setup: `supervisor/tauri/UPDATER-SETUP.md`.
- **Remote force-update (milestone remote-update-trigger):** web Settings → Connections has
  an "Update to latest" button on the machine row (`SupervisorPage.tsx`) that forces the
  LOCAL supervisor to check for and install the latest signed release without waiting for
  the periodic Rust watcher. Chain: `POST /api/supervisors/:id/update` (`hub/src/api/
  supervisors.ts`, same `authorizeSupervisor` gate as `/scan`) → hub WS command
  `supervisor.force_update` over `/ws/agent` → sidecar (`supervisor/src/hub-client.ts`
  `onForceUpdate`) writes a marker file `%LOCALAPPDATA%\remo-code-supervisor\force-update.json`
  (`supervisor/src/runners/force-update-marker.ts`, reusing the same LOCALAPPDATA base dir as
  the session-breadcrumb writer via `supervisorStateDir()`) and acks `supervisor.force_update_ack`
  — the ack only confirms the marker was queued, not that the update finished. The Rust tray
  (`supervisor/tauri/src-tauri/src/force_update_watcher.rs`, spawned from the same `setup` hook
  as `auto_update::spawn_watcher`) polls that marker every ~20s; on finding a new
  `requested_at` it DELETES the marker first (so a relaunched post-install sidecar can never
  re-trigger off the same file) and then calls the existing `auto_update::run_check` — no new
  download/install logic, a force just fast-paths the same check→download→install→relaunch
  pass, and it runs even when the periodic `auto_update` pref is off (`run_check`'s own
  `IN_PROGRESS` guard still makes a force during an active install a no-op). **A NEW SIGNED
  SUPERVISOR MSI IS REQUIRED** for the sidecar+tray halves to reach installed hosts — the
  hub+web halves work immediately, but an old sidecar without the `supervisor.force_update`
  handler just times out the request (502), same compat behavior as `/scan`'s `rescan_repos`.

## CI (Woodpecker-first)

CI/PR-checks/smoke run on **Woodpecker** (`.woodpecker/*.yaml`, one pipeline per file) —
GitHub Actions is reserved for what Woodpecker's `linux/amd64` runner can't do.

- **Woodpecker:** `qc.yaml` (PR-gate: typecheck + `check-baseline` + `migration-verify` +
  orchestrator Postgres-e2e), `docs-drift.yaml` (PR docs-sync drift), `post-deploy-smoke.yaml`
  (push-to-main prod HTTPS smoke after the Coolify rollout), `supervisor-build.yaml` (PR-gate
  for `supervisor/tauri/**` + `supervisor/src/**`: UI `tsc`+`vite build`, then real
  `cargo check` on the self-hosted native Windows agent — this Rust crate is Windows-only,
  so a linux/amd64 cross-check would skip every `cfg(windows)` block).
- **GitHub Actions (platform-locked, keep here):** `release-supervisor.yml` (windows-latest +
  signed MSI/`latest.json`, TAURI signing secrets), `release-mobile.yml` (Windows MSI/NSIS +
  Android APK), `mobile-ios-build.yml` (macOS + Apple toolchain), `mobile-shell-typecheck.yml`
  (paused, manual-only). The mobile workflows are dormant (Phase 12 paused).

When adding a check, default to a new `.woodpecker/*.yaml` pipeline; only reach for GHA if it
needs Windows/macOS or signing secrets.

## PR Hygiene

Periodically `gh pr list` — review open PRs for conflicts, stale branches, or already-applied
changes; flag any to close or merge.
