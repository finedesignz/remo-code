# GitHub-Keyed Sessions (Phase 08)

Sessions are identified by their GitHub origin (`github://owner/repo`) rather than by the local `project_dir` they happen to be opened from. All worktrees, clones, and checkouts of the same repo on the same machine — or across machines for the same user — collapse to one session row, one conversation history, one sidebar entry.

Design source of truth: `.planning/phases/08-github-session-keying/ARCHITECTURE.md`. This doc is the operational reference.

## Why

Per the parallel-worktree mandate (CLAUDE.md rule #20), a user routinely has `remo-code`, `remo-code-feat-foo`, `remo-code-feat-bar` checked out side-by-side. Before Phase 08, each worktree produced its own session row and its own chat history, fragmenting context. GitHub-keying makes "the repo" the unit of conversation; worktrees become metadata.

## Repo-key derivation

A repo key is `github://<owner>/<repo>`, lower-cased, computed from the supervisor's git introspection.

Origin URL forms recognized (case-insensitive on host):

- SSH:                `git@github.com:Owner/Repo.git`
- HTTPS:              `https://github.com/Owner/Repo[.git][/]`
- SSH-with-protocol:  `ssh://git@github.com/Owner/Repo[.git]`

Anything else (GitLab, Bitbucket, self-hosted, forks pointing at a non-GitHub remote) returns `git_origin_github: null` and falls into the local-only path (see *Pending local repos* below). Only the `origin` remote is consulted — other remotes are ignored.

Edge cases (see ARCHITECTURE §10 for the full table): detached HEAD, submodule cwd, monorepo subfolder, fork, repo with no commits yet, and bare repo all behave as documented there.

## Session resolution algorithm

`hub/src/db/dal.ts::findOrCreateAgentSessionV2` wraps the priority-1/2/3 algorithm in a single `BEGIN…COMMIT` with `FOR UPDATE` row locks so concurrent worktree connects can't race.

```
INPUT: userId, projectDir, tokenHash, cliKind, git?

If no git, or !git.is_git_repo, or !git.git_origin_github:
  upsert pending_local_repos(user, hostname, project_dir, is_git_repo)
  return legacy findOrCreateAgentSession (project_dir-keyed)

repoKey = "github://" + lower(owner) + "/" + lower(repo)

BEGIN TRANSACTION

  -- P1: existing github-keyed row for this user
  row = SELECT * FROM sessions
        WHERE user_id=$1 AND repo_key=$2
          AND is_rootless=false AND session_handle IS NULL
          AND deleted_at IS NULL
        FOR UPDATE
  If row: UPDATE token_hash, project_dir, last_activity; return row.

  -- P2: legacy (repo_key IS NULL) row whose project_dir matches the
  -- connecting path OR worktree_parent_path. Pick the most-recently
  -- active as keeper; supersede the rest.
  legacy = SELECT * FROM sessions
           WHERE user_id=$1 AND repo_key IS NULL
             AND is_rootless=false AND session_handle IS NULL
             AND deleted_at IS NULL
             AND project_dir = ANY([projectDir, worktree_parent_path])
           ORDER BY last_activity DESC NULLS LAST
           FOR UPDATE
  If legacy non-empty:
    keeper = legacy[0]
    UPDATE keeper SET repo_key, github_owner, github_repo, …
    FOR each other in legacy[1..]:
      UPDATE SET superseded_by = keeper.id, deleted_at = now()
    return keeper.

  -- P3: brand-new repo-keyed row, protected by the partial unique index.
  INSERT INTO sessions (…repo_key, github_owner, github_repo…)
    ON CONFLICT (user_id, repo_key) WHERE repo_key IS NOT NULL
                                      AND is_rootless = false
                                      AND deleted_at IS NULL
                                      AND session_handle IS NULL
    DO UPDATE SET token_hash = EXCLUDED.token_hash, last_activity = now()
  return inserted.

COMMIT
```

The partial unique index `idx_sessions_user_repo_key_primary` makes P3's `ON CONFLICT` correct. Rootless rows (`is_rootless=true`) and local-only rows (`repo_key IS NULL`) are excluded from the constraint so they never collide.

Tokens: when the supervisor uploads inventory (no runner yet attached) it calls the DAL with `tokenHash=null`. In that case P1 preserves the existing `token_hash`, and P3 inserts a synthetic marker (`pending_supervisor_inventory`). A real runner connect via `/ws/agent` then overwrites the marker through P1.

## Primary and additional sessions (MSESS)

Everything above describes the **primary** session of a repo or directory: the row with `session_handle IS NULL`. There is at most one primary per directory and per `repo_key`, and it is what an agent binds to when its auth frame carries no handle, which is every supervisor that predates handles.

A row with a non-NULL `session_handle` (a hub-minted UUID) is an **additional** session on the same repo or directory. It is addressed only by its handle.

- `session.start` carries `session_handle`; the bridge echoes it in its `/ws/agent` auth frame and in its `session_inventory` entry. A supervisor that understands this lists `session_handle` in the `capabilities` of `supervisor.hello`.
- `launchSessionForUser` (Telegram, `/api/ext/sessions/:id/launch`, scheduler, heal) and `ensureSessionOnline` send the target's handle. On a supervisor without that capability they refuse (`session_handle_unsupported` / no target), because it would start the directory's primary instead. `POST /api/sessions/:id/launch` (the web Start buttons) goes through `launchSessionForUser` as a human call when the row has a handle, so it sends the handle and refuses the same way; a primary keeps its own launch path. A caller's `local_path` on an additional session must be that session's own directory.
- `hub/src/db/session-handle-dal.ts::bindAgentSessionByHandle` binds the socket to that exact row. It never creates a row and never falls back to the primary. Refusals are final and close with 4002: `unknown_session_handle` (also another user's handle), `session_disconnected`, `session_handle_dir_mismatch`.
- Lookups by directory or repo (`findSessionByProjectDir`, `listSessionIdsForRepoKey`, `findAskSession`, task QC's rebind candidates) return the primary only, so automation never lands in an additional session.
- Disconnecting an additional session does not trigger the 30 second reconnect refusal for the directory's primary.

### Sharing one working tree (MSESS-08)

Git does not protect agents that write in one checkout from each other, so sharing is deliberate, visible, and closed to automation. Code: `hub/src/sessions/shared-tree.ts`.

- **Deliberate.** `createAdditionalSession` refuses an occupied directory with `shared_tree_ack_required` unless the caller passes the user's acknowledgement. The answer is stored in `sessions.concurrent_writes_acknowledged`: `true` = shares and acknowledged, `false` = has the directory to itself, NULL = a primary session. The CHECK `sessions_shared_tree_stated_check` rejects a new or updated row with a handle and no answer (it is `NOT VALID`, so an older row cannot stop a boot).
- **Visible.** `GET /api/sessions` and every `session_list` broadcast carry `shares_tree_with`, the number of other live sessions in the same directory on the same host. The sidebar, grid, session picker, mobile list and Connections table show it as a badge.
- **Closed to automation.** `sharedTreeGate` refuses with `shared_tree` when the target was created as a sharer, or when a live or starting sharer uses its directory. It rides every machine gate list and the automated terminal chain. `launchSessionForUser({ machine: true })` and `POST /api/sessions/heal` (409) check as well, because no gate list runs before they start a session: the launch checks the machine it picked, and a heal that names `github://owner/repo` instead of a path is refused while any additional session of that repo is live. A failed check refuses with `shared_tree_check_failed`. People are never refused.
- Not covered: the web app's idle auto-nudge, which is sent from the user's own browser, and supervisor commands such as TEAB, which do not target a session.

Two primary rows that spell one directory differently predate handles and are not treated as sharing.

**Names.** `PATCH /api/sessions/:id/name` `{ name }` renames any of the caller's sessions (1 to 100 characters, whitespace collapsed) and sets `sessions.name_is_custom`. The flag exists because `name` was already filled in automatically: a primary shows its `owner/repo` until someone renames it, and its chosen name after that. An additional session always shows its own `name`. Whoever creates additional sessions supplies the default (`<repo> #2`, `<repo> #3`), which the web sorts by number.

**In the web app** (`web/src/lib/session-list.ts`):

- `collapseWorktrees` never hides a row with a handle; the duplicate-`repo_key` collapse applies to primaries only.
- `nestByRepo` puts a repo's sessions under one sidebar heading once it has two or more. A repo with one session keeps its plain row. Cloud sessions are not nested.
- `sessionTitle` is the label for places that show one session; `siblingLabel` is the shorter one under a repo heading.
- `repoRowSessions` lists a repo's sessions under its row on the Connections page, for that machine only. The row's own Start and Disconnect stay with the primary; each additional session has its own.

### Worktrees (MSESS-07)

`POST /api/sessions/:id/additional` creates another session on the repo of session `:id`. It only creates the row; the client then calls `POST /api/sessions/:id/launch` for it, which starts that session by its handle in its own directory, on its own machine. The new row copies the base session's `dangerously_skip_permissions` and records its directory in `tree_base_dir`, which ties the worktrees of a repo with no `repo_key` together for the per-repo cap and the default name. Code: `hub/src/sessions/worktree.ts`, and `supervisor/src/commands/session-worktree.ts` for the git work.

| Body | Meaning |
|---|---|
| `mode` | `worktree` (default): a git worktree of its own. `same_dir`: share the directory. |
| `branch` | Worktree: the branch to use or create, else `session/<8 hex>` (the same until a session is recorded for it, so a retry after a lost reply reuses the worktree). Same directory: must be the branch already checked out. |
| `name` | Else `<repo> #2`, `<repo> #3`, ... |
| `acknowledge_shared_tree` | Required for `same_dir` when any session uses the directory. |
| `supervisor_id` | The machine to create it on (the web sends the one whose page is open). `supervisor_offline` if it is not yours or not online. `path_outside_roots` if that machine says the directory is not inside its roots (it resolves links before comparing), `folder_check_failed` if it cannot say. |
| `request_id` | Optional UUID. A repeat with the same value (same user and base, 10 minutes) returns the first create's answer, so a retry after a lost response makes no second session. Refusals are not remembered. |

- **Where.** `<repo>-<branch slug>` next to the repo's main working tree, on the machine `supervisor_id` names, else the one that runs session `:id`. The supervisor derives the path; the hub never sends one. It must lie inside a configured root, so a repo that is itself a root is refused with `worktree_outside_roots`.
- **From what.** An existing local branch, else the same branch on `origin`, else a new branch from the remote's default branch after a best-effort fetch (`HEAD` without a remote). The repo's own checkout is not touched.
- **Refusals.** `branch_conflict` (same directory, different branch), `shared_tree_ack_required`, `branch_checked_out`, `worktree_path_exists`, `at_capacity` (429, with `scope`), `supervisor_update_required`, `supervisor_offline`. A refusal leaves no session and no worktree; a `git worktree add` that fails part way (a failing post-checkout hook) is removed. The exception is a lost reply (`supervisor_timeout`): the worktree may exist with no session, and the retry reuses it. `POST /api/sessions/heal` applies the same `branch_conflict` rule when `repo` is a directory path. The hub check is made before the start is reserved, so two starts in the same instant can both pass it; a supervisor that carries MSESS-03 also serialises starts per directory and leaves the tree alone while a session is live.
- **HEAD never moves under a live session.** `POST /api/supervisors/:id/start` with a `branch` answers 409 `branch_conflict` when a session is live in that directory on another branch, and 502 `branch_check_failed` when the current branch can't be read.
- **Removal.** `sessions.hub_worktree_branch` marks a session whose directory the hub made. `DELETE /api/sessions/:id` leaves the worktree on disk and returns it as `hub_worktree: { path, branch }`, and the client offers `POST /api/sessions/:id/worktree/remove`. That refuses while the CLI is still exiting (`session_still_running`, retry after a few seconds), or another session or any open run or reported CLI uses the directory or a folder under it (`worktree_in_use`, also with `force`), and refuses uncommitted, untracked or git-ignored files (`worktree_dirty`; dependency and build folders such as `node_modules` and `dist` don't count), commits no branch holds (`worktree_unreferenced_commits`) and initialized submodules (`worktree_has_submodules`) unless `force` is true. The branch is always kept.
- **Never the user's own directory.** The supervisor writes a marker into the worktree's git admin directory when it creates one and removes only directories that have it, whatever the hub asks. A kept worktree is reused when a new session asks for the same branch.
- **Release.** Needs a supervisor release that carries `session.worktree_ensure` and `session.worktree_remove`. An older one gets `supervisor_update_required`.

## What ships when (MSESS-11)

A hub deploy alone does not give anyone a second running session. The supervisor half needs one signed release.

| Change | Hub deploy | Signed supervisor release |
|---|---|---|
| 01 schema, 02 handle protocol, 08 shared folders, 09 UI (behind `REMO_MSESS_UI`), 05 caps | yes | |
| 03 several runners per repo, 04 resume and liveness | | yes |
| 06 terminal token accounting | | yes |
| 07 `session.worktree_ensure` and `session.worktree_remove` | yes (route) | yes (commands) |
| 10 out-of-band addressing | yes | yes (transcript part) |

Order: deploy the hub, release the supervisor, confirm every host reports the new version and the `session_handle`
capability, then turn on `REMO_MSESS_UI`.

**Which machine gets it.** The "+" sends `supervisor_id`, the machine whose page it is on, and `hostOf`
(`hub/src/sessions/worktree.ts`) creates the session there or refuses `supervisor_offline`. It never falls back to
another host. Without `supervisor_id` the host is where the base session is live, else the one it is recorded on.
The session row keeps a hostname, not a supervisor, so `POST /api/sessions/:id/launch` also takes `supervisor_id`
for an additional session, to tell apart two machines with one hostname. A start that sends none takes the most
recently seen of them.

The "+" picks its base session by `sessions.hostname` (the first host that ever connected the repo, never
updated), so with one repo on two hosts the second host's page may show no "+".

Proven before release by `hub/test/e2e/msess-multi-session.e2e.test.ts` (two sessions on one directory stay
separate; starts, refusals, stops and a disconnect leave no open run) and by the cap guard in
`hub/test/launch-callers-guard.test.ts`. Still to prove: two CLI processes on one path on a real host.

**Names.** `PATCH /api/sessions/:id/name` `{ name }` renames any of the caller's sessions (1 to 100 characters, whitespace collapsed) and sets `sessions.name_is_custom`. The flag exists because `name` was already filled in automatically: a primary shows its `owner/repo` until someone renames it, and its chosen name after that. An additional session always shows its own `name`. Whoever creates additional sessions supplies the default (`<repo> #2`, `<repo> #3`), which the web sorts by number.

**In the web app** (`web/src/lib/session-list.ts`):

- `collapseWorktrees` never hides a row with a handle; the duplicate-`repo_key` collapse applies to primaries only.
- `nestByRepo` puts a repo's sessions under one sidebar heading once it has two or more. A repo with one session keeps its plain row. Cloud sessions are not nested.
- `sessionTitle` is the label for places that show one session; `siblingLabel` is the shorter one under a repo heading.
- `repoRowSessions` lists a repo's sessions under its row on the Connections page, for that machine only. The row's own Start and Disconnect stay with the primary; each additional session has its own.
- The "+" on a Connections repo row (`NewSessionModal`) calls `POST /api/sessions/:id/additional` on the repo's primary (`repoBaseSession`) and then launches the new session. It shows only when the hub has `REMO_MSESS_UI` on (`GET /api/client-config` → `multi_session_ui`; default off until MSESS-05 and 06 are live), and only for a repo whose primary session on that machine lives in that row's folder. The web app does not yet offer to remove a session's worktree after the session is deleted.

**Index rollout.** Uniqueness covers primaries only: `idx_sessions_user_project_primary` and `idx_sessions_user_repo_key_primary`. The stricter indexes they replaced (`idx_sessions_user_project_unique`, `idx_sessions_user_repo_key`) allowed one session per directory and repo, additional ones included, and are dropped at boot. A hub older than #582 (`b63f3f87`) cannot upsert sessions without them, so rolling back past #582 means recreating both first. That only works while no live additional session shares a directory or repo with another live session; disconnect those first.

**Concurrent connects.** `findOrCreateAgentSessionV2` takes (`lockSessionIdentity`) a per-user advisory lock for its transaction. Its insert can name only one of the two indexes in `ON CONFLICT`, so without the lock simultaneous first connects to one repo could fail with a unique violation or a deadlock.

## One repo on two hosts

A repo has one primary row per user, so two hosts with the same repo share it.

- A repo scan never moves a row that belongs to another host (`hostname` set and different).
- If another live primary already holds the target directory, a scan leaves the row's `project_dir` alone.
- A connecting runner takes the directory over. A holder with no `repo_key` is superseded, as in P2; otherwise the row keeps its path.

## Pending-local-repos flow

Folders that are not git repos, or are git repos with no GitHub origin, never get a `repo_key`. They are tracked in `pending_local_repos(user_id, hostname, project_dir, is_git_repo, first_seen_at, last_seen_at)` so the web UI can prompt the user.

- The supervisor reports them on every `supervisor.repo_inventory` (see `hub/src/ws/supervisor-protocol.ts`).
- The hub upserts (`ON CONFLICT … DO UPDATE SET last_seen_at = now()`).
- The Sidebar's **Needs attention** section renders rows from `GET /api/sessions/pending-prompts`.
- **Create on GitHub** → `POST /api/sessions/:id/create-github-repo` (see *Create-on-GitHub flow* below).
- **Dismiss** → `POST /api/sessions/dismiss-local` inserts into `dismissed_local_sessions` and deletes the matching `pending_local_repos` row. The `pending-prompts` query LEFT JOINs against `dismissed_local_sessions` so dismissed folders never reappear, even if the supervisor re-reports them on the next scan.

## Launch flow

Sessions are never auto-spawned. The user clicks **Launch Claude Code** / **Launch Codex** on a session row in the web UI.

```
Web UI
  POST /api/sessions/:id/launch   { cli_kind?, local_path? }
Hub
  - look up session (must be user's, not online, has cwd)
  - resolve cwd:
      1. caller-supplied `local_path` — must match an entry in the supervisor
         inventory for this session's repo_key, else 400 invalid_local_path
      2. repo_key → supervisor inventory canonical path
      3. session.project_dir (legacy)
  - if no cwd → 409 local_path_missing { repo_key, suggested_clone_dir }
  - mint launch nonce (5 min)
  - WS send to supervisor:
      { type: 'session.launch', run_id, session_id, cli_kind, cwd,
        api_key: <nonce>, system_prompt }
  - 202 { launching: true, run_id }
Supervisor
  - spawn runner (claude or codex) in cwd
  - reuse the existing run_started / run_output / run_finished events;
    hub flips sessions.status (offline → thinking → online)
```

Canonical cwd selection (see ARCHITECTURE §15): when multiple local checkouts of the same repo exist, the supervisor prefers a non-worktree over a worktree, and shorter paths over longer ones. The user can override that choice via the Sidebar's Launch dropdown (Phase 08.6); the picker is populated from `session.local_paths[]` which mirrors `getKnownLocalPathsForRepoKey()` in `hub/src/ws/supervisor-registry.ts`.

## Phase 08.6 — one row per repo + worktree picker

`GET /api/sessions` enriches each row with a `local_paths: Array<{ local_path, branch, is_worktree, canonical }>` field, sourced from the per-user inventory cache. The web Sidebar collapses any duplicate `repo_key` rows of primary sessions (defensive — DB dedupe via the partial unique index on `(user_id, repo_key)` is the primary mechanism) and the `LaunchButton` shows a `<select>` next to the button when `local_paths.length > 1` so the user picks a worktree/branch before launching. The selected path is sent as `local_path` in the `POST /api/sessions/:id/launch` body and validated against the inventory cache server-side (no arbitrary cwd injection).

To populate `branch`, `supervisor/src/git-introspect.ts` now runs `git symbolic-ref --short HEAD` per scanned repo (null on detached HEAD). The wire field is optional/back-compat — pre-0.5 supervisors that don't ship branch info still work; the picker simply omits the branch suffix.

### Connections repo-list worktree hide (scan enrichment)

The **settings → Connections** repo table is fed by `POST /api/supervisors/:id/scan`
(`repo.scan` → the legacy `scanAll`/`ScannedRepo` shape), which is a *different*
path from `GET /api/sessions`/`repo_inventory` and carries **no** worktree
introspection. PR #249 added a web filter (`SupervisorPage`) to hide worktrees /
non-canonical sibling clones, but the scan rows never carried `is_worktree` /
`is_canonical`, so the filter was inert and worktrees + branch-checkout sibling
clones still cluttered the list.

Fix (no new supervisor MSI): the hub `/scan` handler now joins each scanned repo
to the supervisor's already-stored `repo_inventory` (the introspection scan, which
*does* carry `is_worktree` + `canonical`) by normalized `local_path` and stamps
`is_worktree` / `is_canonical` onto the response
(`hub/src/api/supervisors.ts::enrichScanWithInventory`). The web filter predicate
is `isWorktreeOrNonCanonicalRepo()` in `web/src/lib/session-list.ts` (single source
of truth; absent flags → shown, so legacy/unenriched entries still render). The
sidebar/session-list path was already correct (collapse by `repo_key`); only the
Connections list was broken. Tests: `hub/test/scan-worktree-enrich.test.ts`,
`web/test/session-list.test.ts`.

## Create-on-GitHub flow

For folders in **Needs attention**, the user can promote a local repo to a fresh GitHub repo:

```
Web UI
  POST /api/sessions/:id/create-github-repo
    { visibility: 'private' | 'public', org?, name? }
Hub
  - gate: must have a local_path; supervisor must be online
  - probe GitHub App scope via the gateway pair:
      GET {GATEWAY_URL}/api/credentials/service/github
    needs administration:write + contents:write
  - if missing scope → 412 github_app_missing_scope
  - enqueue in-memory job; return 202 { job_id, status: 'queued' }
Background job (hub)
  - Octokit: create empty repo under the user's GitHub App installation
  - WS send to supervisor:
      { type: 'create_local_repo_and_push',
        session_id, owner, name, visibility, remote_url }
Supervisor
  - git init (if needed) → add -A → commit -m "Initial commit"
  - git remote add origin <remote_url>
  - git push -u origin HEAD
  - re-run introspection → emit fresh supervisor.repo_inventory
  - hub takes the P2 (legacy → repo-keyed upgrade) path on the next auth
Progress
  - WS broadcasts repo_create_progress { job_id, stage, percent }
```

GitHub credentials are fetched via the gateway pair on every job — there is no `GITHUB_TOKEN` env var on the hub (per the MCP server auth architecture in the repo CLAUDE.md). When the GitHub App installation lacks `administration: write`, the Create button is greyed out client-side; servers still return 412 if a call slips through.

The agent reports the same git origin twice (the user can lie about it — see ARCHITECTURE §9), so this is a labeling decision, not an authorization one. The push target is hub-authoritative.

## Schema reference

All additive, all idempotent. Applied by `hub/src/db/migrate.ts`. Full DDL in `hub/src/db/schema.sql`.

New columns on `sessions`:

| Column          | Type | Notes                                                              |
| --------------- | ---- | ------------------------------------------------------------------ |
| `repo_key`      | TEXT | `github://owner/repo` lower-cased, or NULL for local-only          |
| `github_owner`  | TEXT | denorm for sidebar rendering                                       |
| `github_repo`   | TEXT | denorm for sidebar rendering                                       |
| `superseded_by` | TEXT | FK back to `sessions(id)`; set on legacy rows collapsed by P2      |

New indexes:

- `idx_sessions_user_repo_key_primary` (UNIQUE) on `(user_id, repo_key)` WHERE `repo_key IS NOT NULL AND is_rootless = false AND deleted_at IS NULL AND session_handle IS NULL` — enforces "one primary session per repo per user".
- `idx_sessions_superseded` on `superseded_by` WHERE `superseded_by IS NOT NULL`.

New tables:

- `dismissed_local_sessions(user_id, hostname, project_dir, dismissed_at)` PK `(user_id, hostname, project_dir)`.
- `pending_local_repos(user_id, hostname, project_dir, is_git_repo, first_seen_at, last_seen_at)` PK same.

Rollback is dropping the four columns + two new tables + the partial unique index; the legacy `project_dir` path still works. Zero data loss.

## REST endpoints

All JWT-authed, per-user scoped, Zod-validated. Routes mounted under `/api/sessions/*` in `hub/src/api/sessions.ts`.

### `GET /api/sessions/pending-prompts`

```bash
curl https://app.remo-code.com/api/sessions/pending-prompts \
  -H "Authorization: Bearer $JWT"
# → { "pending": [{ hostname, project_dir, is_git_repo,
#                   first_seen_at, last_seen_at }, ...] }
```

### `POST /api/sessions/dismiss-local`

```bash
curl -X POST https://app.remo-code.com/api/sessions/dismiss-local \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"hostname":"my-host","project_dir":"C:/Users/me/sketches"}'
# → { "dismissed": true }
```

### `POST /api/sessions/:id/launch`

```bash
curl -X POST https://app.remo-code.com/api/sessions/sess_abc/launch \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"cli_kind":"claude"}'
# 202 → { "launching": true, "run_id": "<uuid>" }
# 409 → { "error": "local_path_missing",
#         "repo_key": "github://acme/widget",
#         "suggested_clone_dir": "C:/Users/me/GitHub/widget" }
```

### `PATCH /api/sessions/:id/name`

```bash
curl -X PATCH https://app.remo-code.com/api/sessions/sess_abc/name \
  -H "Content-Type: application/json" --cookie "$COOKIE" \
  -d '{"name":"Release branch"}'
# 200 → { "id": "sess_abc", "name": "Release branch" }
# 400 → { "error": "invalid_input" }
# 404 → { "error": "not_found" }
```

### `POST /api/sessions/:id/clone-here`

```bash
curl -X POST https://app.remo-code.com/api/sessions/sess_abc/clone-here \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"target_root":"C:/Users/me/GitHub"}'
# 202 → { "cloning": true, "req_id": "<uuid>",
#         "target_path": "C:/Users/me/GitHub/widget" }
```

`target_root` is optional; if omitted the hub picks the first root from the supervisor's inventory. The path must be inside one of the supervisor's configured roots — paths outside return 400.

### `POST /api/sessions/:id/create-github-repo`

```bash
curl -X POST https://app.remo-code.com/api/sessions/sess_abc/create-github-repo \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"visibility":"private","name":"widget"}'
# 202 → { "job_id": "<uuid>", "status": "queued" }
# 412 → { "error": "github_app_missing_scope",
#         "missing_scope": "administration:write",
#         "kind": "github_app",
#         "detail": "..." }
```

## Test plan

- Unit: `hub/test/session-keying.test.ts` (parsing + key building).
- DAL e2e: `hub/test/session-keying-dal.test.ts` — concurrent worktrees, legacy upgrade, sibling supersede, no-git fallback (gated on `REMO_E2E_DB_URL`).
- Names and additional-session launch: `hub/test/msess-session-naming.test.ts` (gated on `REMO_E2E_DB_URL`); web nesting and rename: `web/test/session-list.test.ts`, `web/test/session-naming.test.tsx`.
- REST: `hub/test/sessions-launch.test.ts`, `hub/test/sessions-pending.test.ts`.
- Headline e2e: `hub/test/phase-08.e2e.test.ts` — two supervisor connections from different worktrees of the same repo converge on one session row (gated on `REMO_E2E_DB_URL`).
- Triage / classifier-adjacent: `hub/test/triage-schema.test.ts`, `hub/test/coolify-webhook-triage-e2e.test.ts` (Phase 06; unrelated but exercises the same DAL).

## References

- `.planning/phases/08-github-session-keying/ARCHITECTURE.md` — design source of truth.
- `hub/src/db/dal.ts` — `findOrCreateAgentSessionV2`, `getPendingPrompts`, `dismissLocalSession`, `upsertPendingLocalRepoBatch`.
- `hub/src/lib/repo-key.ts` — `parseGitRemote`, `buildRepoKey`.
- `hub/src/api/sessions.ts` — REST endpoints listed above.
- `hub/src/ws/agent.ts` — auth-frame `git` field handler.
- `hub/src/ws/supervisor-protocol.ts` — `SupervisorRepoInventory`, `SessionLaunch`.
- `hub/src/ws/supervisor-registry.ts` — in-memory inventory cache used by `/launch` + `/clone-here`.
- `supervisor/src/` — supervisor-side scanning, runner spawn, push driver.
- `web/src/components/Sidebar.tsx` — Needs-attention section, Launch / Clone buttons.
