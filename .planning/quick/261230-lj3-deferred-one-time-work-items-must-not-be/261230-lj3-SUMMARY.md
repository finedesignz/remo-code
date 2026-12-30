---
quick_id: 261230-lj3
status: complete
---

# Held one-time work items are kept

One-time work items (inbound client email) held by the kill switch were timed out by the work
reaper and then never ran. They now stay queued, a halt after the claim re-arms the task, and the
45 minute ceiling runs from the claim.

Review added: parked and queued-behind paths, publish-in-progress protection (second reply, stale
reaper view, slot release) and a bad or future claim time.

Not covered here (pre-existing): the work reaper does not free the session queue slot;
`scheduler/senders/agent.ts` does not re-arm once tasks; a cost-cap skip after the claim or the
work rate gate can still skip a held item.

Commits: e154732, 7c21317, 51a66fe, 59bdc9c, e4bacdb.
