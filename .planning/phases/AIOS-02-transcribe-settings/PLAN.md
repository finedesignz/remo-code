<!-- updated: 2026-12-30 -->
# AIOS-02: transcription endpoint, key and model are settings

## Goal
Voice input can point at another OpenAI-compatible service by settings, and back again.

## Modules
`hub/src/api/transcribe.ts`. Unset or blank base URL keeps OpenAI.

## Standards
Secrets come from the environment; no key is sent to a host it does not belong to.

## Tasks
1. `hub/src/api/transcribe.ts`: `TRANSCRIBE_BASE_URL`, `TRANSCRIBE_API_KEY`, `TRANSCRIBE_MODEL`.
2. With a base URL set: its own key is required, model is `TRANSCRIBE_MODEL` or `whisper-1`, HTTPS except on loopback, redirects refused. Loopback HTTP bypasses proxies; URLs carry no credentials, query or fragment. Logs identify the host and redact the configured key; client errors contain neither URL nor key.
3. Document them in `docs/chat-ui-architecture.md`.

## Done when
Tests cover the default, the override, and every case that must send nothing.

## Verification
`bun test hub/test/transcribe-target.test.ts`. No setting is changed in production.
