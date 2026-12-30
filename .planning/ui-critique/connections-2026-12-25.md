Single-context critique (no sub-agents).

# Titanium UI critique: Connections "new session" (+) button, PR #600

Verdict: PASS with inherited issues. Checked in a real browser at 390x844 and 1280x800 against a local hub and supervisor (with #583's supervisor half).

## Verified working
Create a worktree session, default names (`app #2`, `app #3`), grouping under the repo row and in the sidebar, the per-repo cap message, no horizontal scroll on the phone, dark theme.

## Fixed in this PR
1. The row had two identical "+" icons (add to group, new session). The new-session button is now a square-plus.
2. Dialog inputs were under 16px, so iOS zoomed on focus.
3. The same-folder checkbox label was under 44px tall.

## Open, inherited from the existing app
- Native `title=` tooltips on row action buttons.
- A modal for a create task, with stacked field labels.
- Header and filter icons under 44px.
- The Start session dialog has no `role="dialog"`.

## Open, specific to this feature
- "+" stays enabled when the supervisor is too old; the error explains it on submit.
- No web offer to remove a worktree after a session is deleted.
