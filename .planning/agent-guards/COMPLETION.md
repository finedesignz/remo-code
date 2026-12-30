# Agent guards (`dev:install-agent-guards`), Dec 25, 2026

| ID | Result | Evidence (command and result) |
|---|---|---|
| 2.1 | PASS | `install.mjs . --check` prints `INSTALLED`; a second install adds nothing (PreToolUse 2, PostToolUse 1, Stop 1). |
| 2.2 | PASS | `model-role-warn.mjs` on an Opus QC spawn and `stop-verify-nudge.mjs` on "There is no Linux build." each print one `WARNING (not blocked)` line; with `stop_hook_active:true` the second prints nothing. All four hooks exit 0 on empty, `null` and invalid JSON input. |
| 2.3 | NA | Not run. It needs a live session that loads these hooks, which happens only after this is on the branch a session clones. |

`.gitignore` still ignores `.claude/` except `settings.json` and `hooks/agent-guards/`.
