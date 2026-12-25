# GOV-05: account policy caps (CAPS-02, CAPS-03)

1. Two nullable `users` columns. NULL = no cap, so nothing changes until the account sets one.
2. Lower-only: the API refuses a value above the hub's limit, and the hub's limit still applies.
3. Daily tokens: refused in the machine gate and the scheduler pre-gate. Human surfaces never.
4. Lifetime turns: `min(hub, account)` in the counter gate and the reservation.
5. A card in Settings > Usage.

CAPS-03: no code. The `taskqc:` and cap-hit QC counters stay owner-reset only.
**Not here:** stopping running work (GOV-06), per-organization caps (TENANT).
**Done when:** real Postgres shows unset = no change, set = refused with the reason, above hub = 400.
