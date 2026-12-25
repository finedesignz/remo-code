# Roadmap: Milestone GOV

Requirements: [GOV-REQUIREMENTS.md](GOV-REQUIREMENTS.md). Every phase ships with a hub deploy only; no
supervisor release is needed. `.planning/ROADMAP.md` still tracks MSESS, the milestone in flight.

| Phase | Requirements | Depends on | State |
|---|---|---|---|
| GOV-00 stop switch and receipts | KILL-01, KILL-02, RCPT-01, RCPT-02 | #592, then #593; #603 | #595 merged, the rest in draft |
| GOV-01 audit export | AUD-01 | nothing | draft #608 |
| GOV-02 audit retention | AUD-02 | GOV-01 | built, draft stacked on #608 |
| GOV-03 spend history | SPEND-01 | nothing | built, same draft |
| GOV-04 lifetime counters | CAPS-01 | #593 | draft #607 |
| GOV-05 account policy caps | CAPS-02, CAPS-03 | GOV-02 | built, draft stacked on #610 |
| GOV-06 cancel running turns | STOP-01 | GOV-00 | with the thread "Show automation receipts and self-repairs" |

SPEND-02 (organizations) waits for TENANT.

## Defaults chosen for the owner

The owner asked that input questions be handled for them. The coordinating Claude session picked these on
Dec 25, 2026. **They are not the owner's decisions**; each can be changed.

| Question | Default | How to change it |
|---|---|---|
| How long is the audit trail kept? | at least 365 days | `REMO_AUDIT_RETENTION_DAYS`; no job deletes these ledgers |
| How long are self-repair records kept? | 90 days (was 48 hours) | `REMO_HEAL_RETENTION_HOURS` |
| Which caps may an account change? (GOV-05) | it can lower the hub's token and lifetime caps, never raise them | built that way |
| Do the `taskqc:` and cap-hit QC counters reset by themselves? (GOV-05) | no, only the owner resets them, as today | nothing was changed |
| Is any of this gated on a paid plan? | no; `../reports/MILESTONE_SUMMARY-GOV.md` suggests the org ledger, policy caps and audit retention for MONEY | decide in MONEY, after the demand test |

## Left

- Merge the drafts in order, then check the live app.
- GOV-06, cancel running turns.
- After #607 merges, its counters list should show an account's own lower turn cap instead of the hub's.
- SPEND-02 (organizations) waits for milestone TENANT.

## Still the owner's

The merges of the drafts above and the live checks after. The demand test (`../PROJECT.md`, "Untested
Assumption") has not been run.
