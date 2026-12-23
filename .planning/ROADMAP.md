<!-- updated: 2026-12-23 -->

# Roadmap: Milestone MSESS (Multiple Sessions per Repo)

Phase goals, success criteria and ordering constraints: [milestones/MSESS-ROADMAP.md](milestones/MSESS-ROADMAP.md).
Requirements: [milestones/MSESS-REQUIREMENTS.md](milestones/MSESS-REQUIREMENTS.md).
Previous milestone: [milestones/PTYCAP-ROADMAP.md](milestones/PTYCAP-ROADMAP.md).

| Phase | Ships via | Status |
|---|---|---|
| MSESS-01 identity-schema | Hub deploy | Built: #582 merged; the second deploy drops the older indexes |
| MSESS-02 agent-handle-protocol | Hub deploy | Merged in #582 |
| MSESS-03 supervisor-multi-runner | Supervisor release | In progress |
| MSESS-04 resume-and-liveness | Supervisor release | In progress |
| MSESS-05 caps-and-budget | Hub deploy | In progress |
| MSESS-06 pty-token-accounting | Supervisor release | Not started, needs 03 |
| MSESS-07 worktree-lifecycle | Hub deploy, or the supervisor release if it needs a new command | Not started, needs 02 and 05 |
| MSESS-08 shared-tree-risk | Hub deploy | Not started, needs 01 |
| MSESS-09 ui-sessions-per-repo | Hub deploy | Not started; the "+" stays behind a flag until 05 and 06 are live |
| MSESS-10 out-of-band-addressing | Hub deploy | Not started, needs 02 |
| MSESS-11 prove-out-and-release | Hub deploy and supervisor release | Not started, needs all |

Known gaps from the supervisor half (#583):

- After a full supervisor app restart, a PTY session does not resume its own CLI conversation, because the human PTY argv may carry no resume flag. MSESS-04's first criterion is therefore met for stream-json sessions only.
- `session_transcript_tail` reads the newest transcript in a directory, which can belong to a sibling session. It belongs to MSESS-10.

Milestone CORCH runs beside this one ([milestones/CORCH-ROADMAP.md](milestones/CORCH-ROADMAP.md)): its code is merged with the flag off, and the live cutover list in `docs/corch-enable-runbook.md` is the owner's.
