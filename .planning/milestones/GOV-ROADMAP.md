# Roadmap: Milestone GOV

Requirements: [GOV-REQUIREMENTS.md](GOV-REQUIREMENTS.md). Every phase ships with a hub deploy only; no
supervisor release is needed. `.planning/ROADMAP.md` still tracks MSESS, the milestone in flight.

| Phase | Requirements | Depends on | State |
|---|---|---|---|
| GOV-00 stop switch and receipts | KILL-01, KILL-02, RCPT-01, RCPT-02 | #592, then #593; #603 | #595 merged, the rest in draft |
| GOV-01 audit export | AUD-01 | nothing | built in this draft |
| GOV-02 lifetime counters | CAPS-01 | #593 | being built |
| GOV-03 spend ledger | SPEND-01 | nothing | next free phase |
| GOV-04 account policy caps | CAPS-02, CAPS-03 | GOV-02 | needs the owner's answers 2 and 3 |
| GOV-05 audit retention | AUD-02 | GOV-01 | needs the owner's answer 1 |
| GOV-06 cancel running turns | STOP-01 | GOV-00 | not started; design first |

SPEND-02 (organizations) waits for TENANT.

## Needs the owner

None of these blocks GOV-03.

1. **Retention.** How long must the audit trail be kept? Today self-heal rows are pruned after 48 hours
   (`REMO_HEAL_RETENTION_HOURS`), so they drop out of the feed and the export. Raising that one setting is
   the cheap first step. Suggested: keep a year.
2. **Caps an account may change.** Suggested: an account can lower the hub's token and lifetime caps, never
   raise them.
3. **QC keys.** Should the `taskqc:` and cap-hit QC counters reset on their own, or only by the owner as now?
4. **Paid tier.** `../reports/MILESTONE_SUMMARY-GOV.md` puts the org ledger, policy caps and audit retention
   in the paid tier. Nothing here gates anything on a plan; that is MONEY's job, after the demand test
   (`../PROJECT.md`, "Untested Assumption"), which has not been run.

Also still the owner's, from earlier milestones: the merges of the drafts above, and the live checks after.
