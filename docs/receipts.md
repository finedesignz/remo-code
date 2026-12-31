# Receipts

One read-only feed of what automation did for an account (Milestone GOV). Every row is read from a
ledger another subsystem writes; the one table that exists only for it is `automation_stopped_runs`.

- API: `GET /api/receipts` (`hub/src/api/receipts.ts`, SQL in `hub/src/db/receipts-dal.ts`)
- Web: Activity page, `#/activity` (`web/src/components/ReceiptsFeed.tsx`, wording in `web/src/lib/receipts.ts`).
  The second tab, `?tab=runs`, is the older feed of scheduled-task runs.
- Reached from the Activity link in the top menu (icons only below 1024 px). Phones have no room for another
  icon in the top bar, so there it is in the profile menu.

## Export (audit)

`GET /api/receipts/export?days=&kinds=` downloads the same rows as CSV (the download button on the Activity
page uses the types and period on screen). Window in days (default 90, cut to the retention below), at most 10,000 rows, newest
first; `X-Receipts-Truncated: true` means older rows did not fit. Cells that a spreadsheet would run as a
formula get a leading `'`. 

## Retention

| Records | Kept | Setting |
|---|---|---|
| The audit trail (every source but self-heal) | at least 365 days | `REMO_AUDIT_RETENTION_DAYS` (floor 90) |
| Self-heal rows | 90 days | `REMO_HEAL_RETENTION_HOURS` (2160, floor 24) |

`REMO_AUDIT_RETENTION_DAYS` bounds how far back the feed and the export reach. No job deletes those ledgers, so
lowering it hides older rows and raising it brings them back. Self-heal rows really are deleted after their
setting; a host that sets it keeps its own value. Both defaults were chosen by the coordinating Claude session
on Dec 25, 2026, not by the owner.

## Sources

| `kind` | Table | What a row means |
|---|---|---|
| `turn` | `automation_inject_ledger` (`inject`) | An automated turn the hub allowed and counted (`allowed`), or one whose reservation was released (`not_sent`). A ledger row is a reservation, so the feed never says "sent" |
| `auto_dev` | `routine_run_log` | An auto-dev decision, with its pull request. A turn that already has a ledger row is not repeated |
| `heal` | `heal_events` | A self-heal attempt and its outcome |
| `site_work` | `work_runs` | Client-site work. A finished run shows the hub's own `deploy_status`, not `completed`. The request text, prompt and sender are never returned |
| `task_check` | `task_qc_findings` | A scheduled-task problem found or fixed |
| `limit` | ledger `page` and `reset` rows, `cap_hit_events`, `token_cap_alarms` | A limit warned about, reached or reset |
| `switch` | `automation_kill_switch`, `automation_stopped_runs` | Automation stopped or resumed (one receipt each), and each run in progress that was stopped ([usage-cost.md](usage-cost.md), STOP-01) |

## Rules

- Every source filters on the caller's user id and on the window (`days`, default 30). A new
  source must do both inside its own branch of `feed()`.
- A global stop shows that it happened, never who did it or why.
- Links can come from agent output, so only `http(s)` URLs leave the hub.
- Paging is by `(time, id)` with microseconds, so rows that share a timestamp are never skipped or repeated.
- The page re-reads its first page on hub events, on reconnect and when the tab returns. It never polls.
  Sources with no hub event (self-heal, site work, checks) appear on the next of those.

Tests: `hub/test/e2e/receipts.e2e.test.ts` (real Postgres), `web/test/receipts.test.tsx`.
