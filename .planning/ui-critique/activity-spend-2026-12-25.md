single-context critique (no separate reviewer), 2026-12-25, Activity: Spend tab and CSV button, 390px and 1280px.

Fixed:
- Desktop: bars and values spread across the whole screen. View now capped at a readable width.
- Phone: the three period choices wrapped. Labels shortened.
- Days with no usage are skipped, which read as a continuous run. A note now says so.

Checked: no sideways scroll, CSV button is 44px and downloads a file at both sizes.

Seen, older than this change, not fixed:
- Selected tab text (`text-blue-300`, shared Tabs) is faint on the light theme.
- The top nav marks Home while on Activity.
- `/api/agentautofix/token` answers 404 on this test hub.
