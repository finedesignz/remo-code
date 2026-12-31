# GOV-03: spend history (SPEND-01)

1. `GET /api/usage/history?days=`: tokens and estimated cost per local day from `token_usage`.
2. A Spend tab on the Activity page: two totals and one row per day with a bar.

**Done when:** real Postgres shows the right local-day buckets and no other account's rows. No schema change.
**Not here:** organizations (TENANT), per-repo breakdown over time.
