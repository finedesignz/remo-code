<!-- updated: 2026-12-30 -->
# AIOS-01: the chat screen gets commands and transcription from its host

## Goal
`ChatSurface` gets command lists and transcription through its optional `ChatHost`.
Self-owned message history still comes from the hub through `useChatSurface`.

## Modules
`ChatSurface` and `web/src/lib/chat-host.ts`. Nothing is installed or replaced.

## Standards
Keep the adapter separate from rendering. No markup or style changes.

## Tasks
1. `web/src/lib/chat-host.ts`: `ChatHost` (`listCommands`, `transcribe`), `ChatHostError`, and `hubChatHost(token)`, which does what the screen did before.
2. `ChatSurface`: optional stable `host` prop, default `hubChatHost(token)`.
3. A parent that owns the data gets no history request from the screen.

## Done when
- The component has no `fetch` of its own.
- A test renders parent-owned mode with a stand-in host and sees no hub request.
- The default host sends the same URLs and headers as before.

## Verification
`bun test web/test/chat-host.test.tsx` and `cd web && bun run build`.
