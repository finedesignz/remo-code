# Milestone TENANT: roadmap

Requirements: [TENANT-REQUIREMENTS.md](TENANT-REQUIREMENTS.md). One phase, one PR. Does not edit the MSESS
files (`../ROADMAP.md`, `../STATE.md`, `../REQUIREMENTS.md`).

| Phase | Goal | Build and test now? | Waits on | Done when |
|---|---|---|---|---|
| TENANT-01 isolation, REST (**done**, unmerged: #612 fixes, #615 sweep) | A second account gets nothing from any REST route | done | #612, then #615 | every `/api` route that takes an id answers 403 or 404 to a second account and changes nothing |
| TENANT-02 isolation, live channels | The same for WebSocket messages | yes | nothing | every client and agent message type naming a session is refused for a second account |
| TENANT-03 hub credentials | Hub-held deploy and notify credentials act only for accounts allowed to use them | mostly in #612 (Coolify, gateway, GitHub App: operator only) | #612; then check what is left, such as email | each such action has a permission check and a test for a second account |
| TENANT-04 accounts | The operator adds and disables accounts | yes | nothing; the live sign-in check needs a deploy | an added account signs in with the hosted login; a disabled one cannot |
| TENANT-05 pairing | Pair a supervisor with a short code | hub half only | open supervisor PRs, a signed supervisor release, a real host | a fresh install pairs without anyone copying a key |
| TENANT-06 license on | Retire the bypass | license check code only | **the landing**, the owner, the live app | production runs with `TITANIUM_BYPASS` off and licensed accounts still work |

**Only after the landing:** TENANT-06, and the supervisor half of TENANT-05. Both also need the live app.

#612 also checks ownership on WebSocket messages, so check what TENANT-02 still needs against it. TENANT-02 to TENANT-04 start after #612 lands. TENANT-05 and TENANT-06 get a phase plan when they are
next.

## Gate before a second account exists

TENANT-01, 02 and 03 must be live first. Until then the hub has one account.
