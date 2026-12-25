# GOV-01: audit export (AUD-01)

**Goal:** an account can download what automation did as one file.

1. `GET /api/receipts/export?days=&kinds=` (`hub/src/api/receipts.ts`): CSV of the rows the feed already
   reads, same tenant scope and hidden fields. 1 to 366 days, at most 10,000 rows, a truncation header,
   spreadsheet formulas defused.
2. A download button on the Activity page using the types and period on screen.
3. OpenAPI and `docs/receipts.md`.

**Done when:** the export matches the feed row for row on real Postgres, holds nothing of another account,
and CI passes. No schema change, no new setting, nothing deleted.

**Not in this phase:** retention (GOV-05), signed or tamper-evident files, scheduled delivery.
