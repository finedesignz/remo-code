# TENANT-02: isolation over the live channels (ISO-02)

1. List every `/ws/client` and `/ws/agent` message type that names a session, supervisor or run.
2. A two-account test sends each with the other account's ids: refused, nothing delivered, nothing changed.
3. A guard fails when a new message type is added without a case.
4. Fix what it finds.

**Done when:** the test passes on `main` in CI.
