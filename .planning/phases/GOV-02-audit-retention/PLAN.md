# GOV-02: audit retention (AUD-02)

1. `REMO_AUDIT_RETENTION_DAYS` (default 365, floor 90) bounds how far back the receipts feed and export reach.
2. Self-heal rows: `REMO_HEAL_RETENTION_HOURS` default 48 hours to 90 days.
3. The Activity filter offers 365 days, so the export can reach the whole year.

**Rule:** nothing may be deleted earlier than before. So no purge job was added for the other ledgers; only the
one existing prune (self-heal) changed, and it got longer. Defaults: see `../../milestones/GOV-ROADMAP.md`.
