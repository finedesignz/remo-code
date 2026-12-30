/**
 * session-handle.ts - MSESS-03/04: per-session identity on a shared directory.
 *
 * The hub mints a UUID for every session beyond a repo's first one and sends it on `session.start`. The supervisor
 * keys its runner on that handle (not on the directory) and echoes it in the `/ws/agent` auth frame and in each
 * `session_inventory` entry. ABSENT means the repo's primary session: one runner per directory, exactly as before.
 */

/** Strict because the handle becomes a `claude` argv value and a transcript file name. */
const HANDLE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isSessionHandle(v: unknown): v is string {
  return typeof v === 'string' && HANDLE_RE.test(v)
}

/** Advertised in `supervisor.hello` so the hub never starts an extra session on a supervisor that would collapse it. */
export const SESSION_HANDLE_CAPABILITY = 'session_handle'

/** `auth_error` reasons by which the hub refuses a handle for good. */
export const FINAL_HANDLE_REJECTIONS: ReadonlySet<string> = new Set([
  'unknown_session_handle',
  'session_disconnected',
  'session_handle_dir_mismatch',
])
