# Milestone GOV: the governance surface (requirements, written Dec 25, 2026)

Source: `../PROJECT.md` item 4 ("org spend ledger, policy caps, audit, kill switch, receipts page"),
`PTYCAP-ROADMAP.md` "Deferred to Milestone GOV" and `../reports/MILESTONE_SUMMARY-GOV.md`.

| ID | Requirement | State on Dec 25, 2026 |
|---|---|---|
| KILL-01 | Stop and resume automation from the web app | draft #592 |
| KILL-02 | Stop automation from Telegram | draft #593 (stop only; resume needs a recent sign-in) |
| RCPT-01 | One feed of what automation did | merged, #595 (`../../docs/receipts.md`) |
| RCPT-02 | A menu link to it | draft #603 |
| CAPS-01 | See and reset the lifetime turn counters | being built (branch `claude/project-thread-3c097j`) |
| AUD-01 | Download the audit trail | GOV-01, this draft |
| AUD-02 | Keep the audit trail for a stated time | open, needs the owner (retention period) |
| CAPS-02 | Set policy caps per account, not only by hub env | open |
| CAPS-03 | A counter policy for the `taskqc:` and cap-hit QC keys | open, needs the owner |
| STOP-01 | Opt-in: a stop also cancels turns already running | open, needs automation ownership per run first |
| SPEND-01 | Spend ledger over time, per account | open |
| SPEND-02 | The same per organization | blocked: there are no organizations until milestone TENANT |

Already in place from PTYCAP: daily cost cap (per user), daily token cap (hub env), lifetime cap (hub env),
kill switch API, and the ledgers the feed reads.
