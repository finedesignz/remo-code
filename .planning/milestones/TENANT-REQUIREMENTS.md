# Milestone TENANT: requirements

Source: `../PROJECT.md`, "Planned Milestones" item 5: "real multi-tenancy: retire `TITANIUM_BYPASS`, working
magic-link, per-user supervisor pairing, prove isolation." Comes after GOV. Written Dec 25, 2026.

One change to the source line: the hub's own magic link was removed (`docs/auth.md`). The Titanium hosted
login is the only login, so AUTH-01 asks that a second person can sign in, not for a magic link.

| ID | Requirement | Phase |
|---|---|---|
| ISO-01 | No account can read or change another's data through the REST API | TENANT-01 |
| ISO-02 | The same over `/ws/client` and `/ws/agent` | TENANT-02 |
| ISO-03 | Anything the hub does with its own credentials is allowed per account, not for any signed-in account | TENANT-03 |
| AUTH-01 | The operator can add and disable an account, and that person can sign in | TENANT-04 |
| PAIR-01 | A user pairs their own supervisor with a short code instead of copying a key | TENANT-05 |
| LIC-01 | The license check matches the current Titanium licensing contract | TENANT-06 |
| LIC-02 | `TITANIUM_BYPASS` is off in production | TENANT-06 |

Not in this milestone: self-service signup (ONBOARD), billing and plans (MONEY), organizations with several
members (needs its own decision).
