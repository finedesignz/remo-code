# CORCH Linux slots (headless per-slot supervisor image)

Milestone CORCH phase 10 (R4.6, R4.7). `Dockerfile.slot` builds ONE headless supervisor image; each Claude account
runs as its own container (a "slot") that registers with the hub and advertises `account_slot` in `supervisor.hello`
(CORCH-09). This phase builds the image only. Nothing is deployed and no real token exists in the repo.

The image runs the supervisor Bun source (same path as `tools/cloud-session/`): no Tauri, no ConPTY sidecar
(`pty-host.mjs` runs under the bundled Node), non-root (`node`, uid 1000), `claude` CLI installed globally.

## One app per slot

Create one Coolify application per account slot, all from `Dockerfile.slot` (build context = repo root). Never run two
accounts in one container: the slot token, config dir and volumes are per account. The image bakes
`REMO_MAX_CONCURRENT=1`, but `tools/cloud-session/write-config.ts` raises the effective `max_concurrent` to at least 2
whenever `REMO_ACCOUNT_SLOT` is set: a resident interactive session at `/data/work` holds one supervisor slot, and a
cap of 1 would refuse every CORCH worker `session.start` with `concurrency_cap`. Values above 2 are kept as set.

## Runtime secrets

All are runtime env (Coolify "runtime only", never build args). The image has no ARG and no secret ENV; the entrypoint
refuses to start (exit 64) if any required one is missing and never prints a value.

| Variable | Required | Meaning |
|---|---|---|
| `REMO_ACCOUNT_SLOT` | yes | Slot id, `^[A-Za-z0-9_-]{1,64}$`; advertised as `account_slot` |
| `REMO_HUB_URL` | yes | Hub origin, for example `https://app.remo-code.com` |
| `REMO_API_KEY` | yes | This slot's own `purpose='host'` key (`POST /api/api-keys {host:true}`), written to a 0600 `supervisor.json` at start |
| `CLAUDE_CODE_OAUTH_TOKEN` | yes | Exactly one account's subscription OAuth token; handed to the spawned `claude` child and used by the supervisor itself for the CORCH-14 quota poll (Authorization header only; never logged or sent to the hub). No API key is supported |
| `REMO_SLOT_CLONE_REPOS` | no | `0` disables the start-up GitHub repo sync (see "GitHub repos"); default on |
| `REMO_SLOT_QUOTA_INTERVAL_MS` | no | Quota poll cadence, default `300000`, clamped to `60000`..`480000` (docs/corch.md "Built-in quota source") |
| `GH_TOKEN` | yes | Owner fine-grained PAT (`finedesignz`, enrolled repos only, Contents + Pull requests read/write, 90 days or less; see the runbook item 7). Git credential (also used by `gh api` for `corch.pr_lookup`); the entrypoint refuses to start without it. Wired through an in-memory credential helper (the supervisor already redacts this exact name from child output) scoped to `https://$REMO_GIT_HOST` (default `github.com`) only; nothing written to disk |

Non-secret defaults baked in: `REMO_ROOTS=/data/work`, `REMO_SLOT_CLAUDE_CONFIG_DIR=/data/claude`,
`REMO_CODE_CONFIG_DIR=/home/node/.config/remo-code`, `REMO_MAX_CONCURRENT=1`.

On first start the entrypoint writes `/data/claude/settings.json` with a permission allowlist (A8) if none exists; an
operator-edited file is never overwritten.

## Volumes

- `/data/claude`: this slot's Claude config dir (`CLAUDE_CONFIG_DIR` of the child). Persist per slot.
- `/data/work`: repo checkouts and CORCH worktrees. Persist per slot.

## GitHub repos

On every start the entrypoint loads the GitHub repos `GH_TOKEN` can reach (`GET /user/repos`, owner and organization
repos, archived ones skipped) into `/data/work/<owner>/<name>`: the same canonical path `corch.worktree_ensure` uses,
so CORCH reuses these clones. It runs in the background (supervisor start is never delayed or failed by it), clones
only what is missing and never touches an existing path (no pull, no fetch). The supervisor's periodic repo rescan
reports new clones to the hub, so they appear in the repo list within one rescan interval. A repo the token cannot
read is not listed; widen the PAT's repository selection to load more. `REMO_SLOT_CLONE_REPOS=0` turns the sync off;
it also does not run when `REMO_GIT_HOST` is not `github.com`.

## Update path

Rebuild the image from the target commit and redeploy the slot app (one at a time; a running session is lost on
restart and the hub reclaims it by lease). Volumes keep the config and checkouts. Rotating a slot token is an owner
action: change the Coolify runtime secret and redeploy.

## Slots never host the orchestrator

The per-user orchestrator session runs on its home host (the owner's PC). A slot supervisor (one that
advertises `account_slot`) is skipped by orchestrator target selection unless it is the explicit request or the
user's `preferred_supervisor_id`, and a `supervisor.hello` from a slot never auto-launches the orchestrator
(`slot_supervisor`). An existing orchestrator row pins its host (hostname + project_dir under that supervisor's
roots); if that host is offline the launch answers `no_online_supervisor` rather than moving to a slot.

## Registration check

1. Container log shows the supervisor connecting; no `[remo-slot] ... is required` line.
2. `GET /api/supervisors` lists the host with `online: true` and its `account_slot` equals `REMO_ACCOUNT_SLOT` (read from the live hub registry; `null` when offline).
3. `docker exec <c> id -u` is not 0; `docker history --no-trunc <image>` and `docker inspect <image>` contain no token.

Local smoke (dummy values only): `docker build -f Dockerfile.slot -t remo-slot .` then run with
`-e REMO_ACCOUNT_SLOT=slot-a -e REMO_HUB_URL=<local hub> -e REMO_API_KEY=<local host key> -e CLAUDE_CODE_OAUTH_TOKEN=dummy -e GH_TOKEN=dummy`.

## CI

`.woodpecker/slot-image.yaml` builds the image on pull requests that touch it (linux/amd64, plain
`docker build` against the host daemon, image removed after: no registry push, no deploy). `supervisor/test/corch-slot-image.test.ts` statically pins non-root, no secret ARG/ENV, and
no Tauri/ConPTY. Deploying slots with real tokens is CORCH cutover item 8.
