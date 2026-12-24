# GOV: opt-in stop of running automated turns - PARKED, do not merge as is

This branch has a hub-only version (engage with `stop_running`, `/halt now`, a checkbox on the web).
CI is green, but review found it unsafe. `cancel` names a session, not a turn, and the hub cannot know
which turn the CLI is on.

## Why it is parked
1. **It can interrupt a person.** A run waiting for its result envelope keeps its hook armed after the turn
   ended (20 min to 2 h). Prompts typed on the web or sent through the Chat API bypass the pipeline, so a stop
   then cancels the person's turn. Reproduced on the real pipeline.
2. **It can miss.** The supervisor holds a prompt until the runner is ready (up to 30 s) but applies `cancel`
   at once. The prompt then runs anyway, after the hub reported it stopped. Reproduced on the real bridge.
3. **A stop looks like a crash to every store.** Scheduler: failure post-run actions and heal. Corch: an attempt
   is used up and the next item may launch. Revanote: a failure callback. (Read in code, not run.)
4. A deferred cancel is counted as stopped before it happened.
5. On the web there is no way to retry once automation is already stopped.

## What the finished version needs
- Supervisor release: `cancel` carries the prompt's token; the bridge drops a prompt it still holds, interrupts
  only when that token is the running turn, and answers `cancelled | not_running | dropped`.
  Touches `supervisor/src/runners/session-bridge.ts`, so start after #583 and #591 merge.
- Hub: count a turn as stopped only on that answer; an older supervisor is reported as "cannot stop".
- A `markCancelled` on the run store: scheduler status `cancelled` with no failure chain or heal; corch requeues
  without using an attempt; revanote sends its own reason.
- Web: a "stop running turns" control on a row that is already stopped.
