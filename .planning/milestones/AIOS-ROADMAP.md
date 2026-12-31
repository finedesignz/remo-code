<!-- updated: 2026-12-30 -->
# Milestone AIOS: Remo integration changes

Remo keeps its own sessions, runs, repos and receipts.

| Phase | What changes in Remo | State |
|---|---|---|
| AIOS-01 | The chat screen gets commands and transcription from its host | Built |
| AIOS-02 | The transcription endpoint, key and model are settings | Built |

## Remo follow-up

`useChatSurface` still reads history from the hub in the self-owned data path
(`cell` and `mobile-expanded`). Move that fetch behind `ChatHost` before packaging
the screen for reuse.

Later phases move more functionality onto shared services and are tracked outside this repository.
