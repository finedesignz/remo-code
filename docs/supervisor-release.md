# Next supervisor release: 0.16.0 (prepared, not tagged)

The version is bumped. Nothing is released until someone pushes the `supervisor-v0.16.0` tag
(`.github/workflows/release-supervisor.yml`).

## Release notes

- Several sessions can run on one repo folder, each with its own process and conversation. A repeated start reuses the
  running one. Starting a session never switches the branch or pulls while another is live in the folder.
- Terminal token usage is counted per session when sessions share a folder. A terminal whose transcript cannot be
  identified is not counted, and a warning is logged. With a CLI too old to keep a process list, sessions that share
  a folder are matched by start order, so usage can be credited to the wrong one (never counted twice).
- Starting another session in its own git worktree (#590).
- A session transcript can be read per session, not only per folder (#588).
- Dependency updates, including `windows` 0.62 to 0.101 and `cookie` 0.18.3.
- Release signing uses the renamed Artifact Signing package (#597, landed with #606).

Known limits: after a full app restart a terminal session does not resume its own CLI conversation. The terminal token
counting has not been tried on Windows.

## Checklist

1. On `main`: #591 (carries #583 and #581), #590 and #606 (carries #597). Recheck the notes above against what actually merged.
2. #586 (several live sessions per repo in the database) is live on the hub. Done Dec 25.
3. `bun test supervisor/test/version-drift.test.ts` passes and the `supervisor-build` check is green on `main`.
4. Tag `supervisor-v0.16.0` on `main`. This is the first signed build with the new signing package, and `windows` moved
   a long way, so watch the Windows job.
5. The release has the `-setup.exe` and a signed `latest.json`.
6. Hosts report 0.16.0 and the `session_handle` capability.
7. Live prove-out on a real host: two sessions on one repo, separate output and transcripts, stopping one leaves the
   other (MSESS-11 task 6).

Roll back: delete the GitHub release so `latest.json` points at 0.15.1 again, then fix forward with a new version.
Hosts that already updated stay on 0.16.0.
