# MSESS-11: prove-out and release (draft, written Dec 25, 2026)

Requirements: QC-01, QC-02, QC-03, MIGR-03 (`../../milestones/MSESS-REQUIREMENTS.md`).

## Start when these are on main

| PR | Carries |
|---|---|
| #581 | MSESS-05 caps |
| #583 + #591 (landing together) | MSESS-03, 04, 06 (supervisor) |
| #585 + #589 + #590 (landing together) | MSESS-07, 08, 09 |
| #599 | run-to-session binding, blocking type check |

Before writing anything, re-read the merged code: the names below come from before those merges.

## Tasks

Tasks 1 to 3 touch different files and can run in parallel. 4 to 6 run in order.

1. **QC-01, two sessions on one directory.**
   - Hub, `hub/test/e2e/msess-multi-session.e2e.test.ts` (real Postgres): two `/ws/agent` sockets, same `project_dir`, different handles. Expect two session rows, two runs, two separate message histories. Then run the ghost reaper, dead-session reaper and idle teardown against one; the other stays online with its run open.
   - Supervisor, `supervisor/test/`: two starts on one repo path spawn two processes (fake CLI); stopping one leaves the other; a repeated start for one session reuses its runner.
2. **QC-02, no run leak.** Same e2e file: start and stop N sessions per repo, including refused starts (both caps, `branch_conflict`, `shared_tree`) and a supervisor disconnect. Expect zero open `session_runs`, and every bound run has a `session_id`.
3. **QC-03, caps cannot be skipped.** Guard test: every file that reserves or launches a session goes through `reserveSessionSlot` and `checkSessionCaps`. Extend the existing `launch-callers` and `session-start-senders` guards rather than adding a parallel scan. `token-cap-coverage.test.ts` already covers the two daily caps.
4. **MIGR-03, docs.** Release-gating table (hub-only vs signed supervisor release) in `docs/github-session-keying.md`; update `CLAUDE.md` and `.planning/ROADMAP.md` rows.
5. **Supervisor release.** One release for 03, 04, 06 and 07's two commands: bump the version, tag `supervisor-v*`, confirm the signed installer and `latest.json` publish, then confirm hosts report the new version and the `session_handle` capability.
6. **Live prove-out.** Two sessions on one repo on a real host: separate output, separate transcripts, stopping one leaves the other. CAP-05 asks for a live refusal of a second terminal once the user's token ceiling is used up.

## Known limits to state, not fix here

- After a full supervisor restart, a terminal (PTY) session does not resume its own CLI conversation. MSESS-04's first criterion holds for stream-json sessions only.
- #591 has not been tried on Windows.

## Needs a Windows host

Task 6's terminal checks. A Linux slot can cover the stream-json half.
