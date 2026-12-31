# TENANT-01: isolation proof over the REST API (ISO-01)

1. `hub/test/e2e/tenant-isolation.e2e.test.ts` drives the real app on real Postgres with two licensed
   accounts.
2. It finds every `/api` route with an id in its path from the app's own route table, so new routes are
   probed without being listed.
3. Account B calls each with account A's ids: 403 or 404, none of A's text in the answer, A's rows unchanged.
4. A positive control shows A does see that data. A second test checks the list routes.
5. Fix what it finds.

**Not here:** WebSocket messages (TENANT-02), hub-held credentials (TENANT-03), routes whose path carries a
secret (webhooks).
**Done when:** the test passes on `main` and runs in CI with the other e2e tests.

**Status:** done, not merged. The ownership checks are in #612; the sweep test is in #615, stacked on it.
