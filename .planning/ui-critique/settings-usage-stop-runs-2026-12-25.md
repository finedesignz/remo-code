Single-context run (no sub-agents).

# Settings > Usage: stopping runs in progress (STOP-01)

Route `#/settings?tab=usage`, slide id `p-settings-usage`. Scope: the new row in the Automation card,
its confirmation dialog, and the new receipt on `#/activity`. The rest of the page was not judged.

Evidence, from a local build in Chromium with two scheduled runs in flight against a stand-in agent:
360, 390, 768 and 1280px have no horizontal scroll, the row's icon button is 44x44, the dialog names
each run and its buttons are 44px tall on the phone, and the receipts name each stopped task.
Screenshots are not committed.

## Findings

- None new in the row, dialog or receipt. The control is an icon button with a styled tooltip and an
  accessible name, as in the rows above it.
- GAP: a confirmation dialog's buttons are words (the existing pattern of the stop dialog above).
- Pre-existing, not from this change: dialog buttons are 32px tall on desktop widths.

## Verdict

`#/settings?tab=usage` (new row only): PASS 1 / FAIL 0 / GAP 1. No page review deck: the change is one
row and one dialog, and it is in a draft pull request.
