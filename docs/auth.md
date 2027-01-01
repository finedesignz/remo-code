# Auth model

> **Current (2026-10-25): Titanium hosted login is the ONLY login.** The user signs in on the
> Titanium Labs page (`auth.titaniumlabs.us`) and returns to `/auth/callback`; the portal sends
> any sign-in email, branded by `app_id=remo-code`. The hub has NO in-app login form, NO password,
> NO own magic link, NO Bearer-JWT login and NO server-side call to the portal's
> `send-magic-link`. Removed in this change: `POST /api/auth/login`, `/register`,
> `/login/request-link`, `/login/callback`, `/finalize-mobile`, `POST /auth/email`,
> `/api/setup/*`, `ALLOW_LEGACY_LOGIN`, `LEGACY_MAGIC_LINK_LOGIN`, `MAGIC_LINK_SECRET`,
> `hub/scripts/migrate-users-to-titanium.ts`. The `users.password_hash` column and the
> `auth_handoff_tokens` table stay in the schema, inert (never dropped).
> Session cookie, CSRF, and the license gate (`hub/src/license-gate.ts`) are described in code comments
> and `CLAUDE.md`; the pre-2026-10 Phase 07 narrative was removed (see git history).

## Titanium hosted login (current)

Canonical consumer contract: titanium-licensing `docs/consumer-integration/README.md`
§3.3 (exchange), §3.3.1 (login CSRF), §3.3.2 (logout), `bun-hono.md`, `tauri.md`.
Code: `hub/src/api/titanium-auth.ts` (routes, mounted at `/auth`, root, NOT under `/api`),
`hub/src/auth/titanium-login.ts` (portal calls, pending cookies), `hub/src/auth/purpose-tokens.ts`
(HKDF keys), `hub/src/db/titanium-link-dal.ts` (user linking). Titanium app slug: `remo-code`.

| Route | What it does |
|---|---|
| `POST /auth/start` | The only login entry: the "Sign in with Titanium Labs" button (form). **Origin must equal `REMO_PUBLIC_URL`** (missing or foreign → 403/redirect error). App shell: JSON `{client:"app"}` from the exact Tauri WebView origin answers `{url}` (see "App shell"). Same Origin rule. `remo_login {state, verifier}` → 303 `https://auth.titaniumlabs.us/login?app_id=remo-code&return_url=<REMO_PUBLIC_URL>/auth/callback?state=…&code_challenge=…&code_challenge_method=S256` (passkey first, email link, Google per the app's portal policy). |
| `GET /auth/callback?state&act` | `state` matches `remo_login` (constant time): `POST /api/exchange {act, app_slug:"remo-code", code_verifier?}` → link user → session. **No match** (link opened on another device, or a link someone handed you): exchange, park the identity in `remo_confirm` (signed, 5 min, own key, csrf; email + accountId only, never the license key) and 303 `/auth/confirm`. **No match and the URL carries `code_challenge`** (a hosted, PKCE-bound login: only the starting browser holds the verifier): the exchange is NOT called (it could only fail and would spend the act); a plain 400 page says "Finish signing in in the browser where you started, or start again", nothing minted, no cookie touched. Nothing is minted on a GET without a state match. |
| `GET /auth/confirm` / `POST /auth/confirm` | "Sign in as a\*\*\*@x.com?" page. The POST mints only with Origin == `REMO_PUBLIC_URL`, a valid `remo_confirm`, and the matching csrf field. Cancel keeps any existing session. |
| `POST /auth/app-finalize` | Tauri shell deep-link leg (see "App shell" below). |
| `POST /auth/logout` | Clears the hub session, CSRF and pending cookies (a missing Origin is accepted, a foreign one refused) → 303 (a top-level GET, no page or script) to `https://auth.titaniumlabs.us/api/auth/logout?return_url=<encoded REMO_PUBLIC_URL/#/login?signed_out=1>`, so the portal's own 7-day session ends too (a cross-site POST would carry no SameSite=Lax portal cookies). `GET /auth/signed-out` (old links) is a plain 303 to the SPA login: it touches no cookie and never hops to Titanium (no logout CSRF). |

**Exchange checks (fail closed).** Non-2xx or non-JSON → `exchange_failed`; `appSlug` missing
or not `remo-code` → `wrong_app`; empty email → refused. The email is trimmed + lowercased.
`accountId` (optional) is carried into linking. `licenseKey` is ignored here (see "License").

**Keys.** One key per purpose, `HKDF-SHA256(SESSION_SECRET, "remo-code/session-secret/v1",
"remo-code:<purpose>", 32)` for `pending-login` and `pending-confirm`; verify pins HS256 and the
`purpose` claim. `SESSION_SECRET` unset or < 32 chars → the start routes refuse
(`/#/login?error=server_misconfigured`), never a fallback key. The dashboard session itself is
unchanged: opaque `remo_…` token, sha-256 in `auth_sessions`, `__Host-remo_sid` (see below).
Any mint failure is the normal error redirect, never an unhandled 500. No logout CSRF: a failed
login (exchange, linking refusal, session-create error) on the callback, `/auth/confirm` or
`/auth/app-finalize` leaves the inbound session cookie and row untouched; a successful login
revokes the inbound session row only AFTER the new one exists (the step-up gate keys on
`auth_sessions.created_at`).

**Pending cookies.** `remo_login` / `remo_confirm`: HttpOnly, Secure (unless `REMO_PUBLIC_URL`
is plain http), SameSite=Lax, `Path=/auth`.

**CSP.** `form-action 'self' https://auth.titaniumlabs.us` (browsers apply form-action to the
303 after `POST /auth/start` and to the 303 after the SPA's `POST /auth/logout`).

### User linking (`linkTitaniumLogin`)

One transaction under an advisory lock:
1. `users.titanium_account_id = accountId` (column added in `schema.sql`, nullable, UNIQUE where not null) → that user.
2. Else `lower(btrim(users.email)) = <verified email>`. Two rows for one normalized email → `account_ambiguous` (refused). One row: attach the accountId on first sight; a row that already carries a **different** accountId → `account_conflict` (refused, never overwritten).
3. Else no user: **no self-signup.** The only creation path is the first-user bootstrap — the users table is EMPTY and the verified email equals `REMO_BOOTSTRAP_ADMIN_EMAIL` → that user is created as `admin` with no password. Otherwise `no_account`. Further users are added by the operator (below); the first Titanium login attaches the accountId.

### Adding and disabling accounts

Admin role only, under `/api/admin` (changes need a login under 15 minutes old). There is no delete.

| Route | Effect |
|---|---|
| `GET /api/admin/users` | Accounts with `role`, `created_at`, `disabled_at`. |
| `POST /api/admin/users` `{email}` | Adds a `user`-role account. 409 `account_exists` if the email is taken, compared case-insensitively. |
| `POST /api/admin/users/:id/disable` | Sets `users.disabled_at`: sign-in is refused (`account_disabled`), dashboard sessions and api keys are revoked, open sockets closed, the Telegram chat unlinked. Key lookups, socket sign-in and the hub-operator check also refuse a disabled account. Not allowed on yourself (`cannot_disable_self`). |
| `POST /api/admin/users/:id/enable` | Sign-in works again. Keys and sessions that exist when the account is enabled again are dropped, so ones from before or during the disable stay dead and Telegram stays unlinked. |

Admins do the same from Settings → Profile → **Accounts** (`web/src/pages/settings/AccountsCard.tsx`); nobody else sees that card.

Disabling does not delete or switch off the account's scheduled tasks or webhooks. A scheduled task that comes due is recorded as skipped (`account_disabled`) without post-run actions; a one-time task is used up that way. Runs that finish after the disable, and actions still waiting on their delay, fire nothing either. Their error, feedback, Coolify and Revanote intake is answered like an unknown key, and error, orchestrator and self-heal notifications to them are dropped. A Revanote callback still pending at the disable is dropped for good.

No backfill is needed: existing users are linked by email on their first Titanium login.

### App shell (Tauri, `remo-code://` deep link)

`tauri.md`: PKCE + `app_slug` are mandatory, because a custom-scheme return is owned by no
registered app. The SPA detects the shell (`?remo_shell=` marker set by `mobile/tauri/ui/src/main.ts`,
kept in sessionStorage) and the login button calls `POST /auth/start {client:"app"}` (answers the hosted-login URL, the WebView navigates to it): `remo_login` then holds
`{state, verifier, client:"app"}` in the WebView's cookie jar and the return URL is
`remo-code://auth/callback?state=…&code_challenge=…&code_challenge_method=S256`. The shell
(`mobile/tauri/src-tauri/src/lib.rs`) POSTs `{state, act}` to `/auth/app-finalize` from that WebView;
the hub requires Origin == `REMO_PUBLIC_URL` or one of the exact Tauri WebView origins
(`tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`; `MOBILE_TAURI_ORIGINS_ENABLED`,
admitted on `/auth/start {client:"app"}` and `/auth/app-finalize` only, with CORS + credentials for those
origins only and a `SameSite=None; Secure; Partitioned` `remo_login` when the request came from one; a
missing Origin is still refused), a `client:"app"` pending cookie with a verifier and a
state match, then exchanges with the verifier. A deep link this device did not start is refused
(401, no confirmation fallback). The old `finalize-mobile` handoff was removed (it bound nothing to the device that started the login).

### Flags

| Env | Default | Effect |
|---|---|---|
| `REMO_PUBLIC_URL` | `https://app.remo-code.com` | Origin of the hub: callback return URL and the required `Origin` of every state-setting POST. Never the Host header. |
| `REMO_BOOTSTRAP_ADMIN_EMAIL` | unset | First-user bootstrap (empty users table only). |
| `TITANIUM_BYPASS` | `false` | **License switch only**: skips the Keygen JWKS warm and the license gate. It does not touch login: the hosted login keeps working. |

### License (unchanged in this release, follow-up)

The license gate still uses the Keygen JWKS/JWT mirror and `SISMEMBER titanium:blocklist`
(`hub/src/titanium-client.ts`). Canonical is the offline Ed25519 license-key validation with the
`blocklist:license:<id>` key (titanium-licensing README §4). Not changed here.

## Chat via API key (`chat:session`)

A server (e.g. AgentAutofix) can drive an EXISTING live session like the browser `/ws/client` does, with
`Authorization: Bearer remokey_...` over `/api/chat/*` (`hub/src/api/chat.ts`, auth `hub/src/auth/chat-api-key.ts`).

- **Scope `chat:session` is EXPLICIT-only** (`hasExplicitScope`): a legacy NULL-scopes key never has it, no other scope
  implies it, and the key reaches NOTHING else (`/api/ext` needs `ext:read`, `/api/plugin` needs `agent`, every other
  `/api/*` path is 403 `api_key_not_allowed`). Mounted before the cookie catch-all (mount-order invariant).
- **Mint (minimum):** signed in with a fresh login, `POST /api/api-keys {"name":"aaf-chat","scopes":["chat:session"]}`
  (cookie auth + step-up; an api key can never mint a key). The raw key is shown once. Do not add any other scope.
- **Routes:** `GET /api/chat/sessions?project_dir=<abs>`, `GET /api/chat/sessions/:id/messages?limit=N`,
  `POST .../messages {content, images?, id?}` (202 `{id}`), `POST .../cancel`, `POST .../permission {request_id, approved}`,
  `POST .../question {request_id, answer}`, `GET .../events` (SSE: each `data:` line is the `/ws/client` JSON event; `: hb`
  comment every 15s; on reconnect refetch `/messages`). Every session id is same-user checked (404 otherwise).
- **Send gates:** same as WS `send_message` (dedupe on `id`, license, threshold, scheduled-run fence) plus daily cost + token caps.
  The actor is server-inferred `external-chat` (automation): a **pty-interactive session is refused** (409
  `automation_blocked_on_pty:external-chat`); the key only drives stream-json sessions. Refusals are also emitted on the SSE
  stream as `send_refused`. Cloud sessions are not supported (409).
- **Blast radius:** a `chat:session` key can drive ANY of the owner's stream-json sessions: send prompts, cancel turns, and
  approve permission requests and answer questions (i.e. authorize tool use). Mint it ONLY for the AgentAutofix server, store it
  in Proton Pass + the Coolify env of that app, never in a repo or log, and rotate it (revoke + remint) on any suspected exposure.
  Limits: 4 concurrent SSE streams per key, 30-minute stream lifetime (clients reconnect and refetch `/messages`), the key is
  re-verified on every SSE heartbeat (a revoked key closes its streams), slow SSE consumers are dropped, request bodies are
  capped (~52MB), image `media_type` must match `image/*`, and the pre-auth rate limit is per client IP.
  A send id is idempotent only after a successful dispatch: a refused send (offline, gate, 409) releases the id so a retry re-sends.

## Ownership of ids, and operator-only actions

A route or socket frame that takes an id (session, supervisor, run, job, GitHub installation) checks it
against the signed-in account before acting. A user-scoped DAL query is enough where one is on the path;
where the action goes through an in-memory registry (live channels, supervisor sockets) or a stored id
(a task's `target_id`, a post-run action's `report_session_id`), `hub/src/auth/ownership.ts` or the
registry entry's `userId` is the check.

Some actions spend a credential that belongs to the whole hub, so no per-account row can vouch for the
target. Only the operator may trigger them (`isHubOperator`: an admin, or on a hub with no admin the
oldest account):

| Action | Credential | Non-operator sees |
|---|---|---|
| SDK setup env push and redeploy | `COOLIFY_TOKEN` | `coolify_env_error: operator_only` |
| `log_check` task | `COOLIFY_TOKEN` | run `failed` / `operator_only` |
| `deploy_verify` redeploy (the probe still runs) | `COOLIFY_TOKEN` | redeploy skipped |
| Deploy-failure log excerpt in triage | `COOLIFY_TOKEN` | `[log_unavailable: operator_only]` |
| `github_issue` post-run action | gateway GitHub token | skipped |
| Create GitHub repo from a session | gateway GitHub token | 403 `operator_only` |
| Adopt installations from the GitHub App's list | App private key | 403 `operator_only` (`/sync`), no auto-sync |

A GitHub installation linked to one account is not moved to another unless it was revoked. The one exception: the operator connecting that single installation through `/api/github/callback` takes it back from a non-operator. Only the operator can link through the callback or `/sync`.

## Browser security headers

The web app's files are served by `Bun.serve`, outside Hono, so the middleware alone never covers
them. Both paths take their values from `securityHeaderValues` in
`hub/src/middleware/security-headers.ts`: the API through `securityHeaders()`, and the built web
app through `serveStatic` (`hub/src/static-files.ts`). A new image, frame, script or connect
origin used by the web app has to be added to that policy. Pinned by
`hub/test/static-headers.test.ts`.
