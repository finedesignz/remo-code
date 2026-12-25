import { sql } from './postgres.ts'

export type HandleBindResult =
  | { ok: true; sessionId: string }
  | { ok: false; reason: 'unknown_session_handle' | 'session_disconnected' | 'session_handle_dir_mismatch' }

/** Same directory, ignoring separator style and, for Windows paths only, case. */
export function sameDir(a: string, b: string): boolean {
  const norm = (p: string) => {
    const s = p.replace(/\\/g, '/').replace(/\/+$/, '')
    return /^([a-z]:|\/\/)/i.test(s) ? s.toLowerCase() : s
  }
  return norm(a) === norm(b)
}

/**
 * MSESS-02: bind an agent socket to the session its handle names. The hub mints
 * the handle when it creates the row, so this never creates one. Every refusal is
 * final for the caller; there is no fallback to the directory's primary session.
 */
export async function bindAgentSessionByHandle(input: {
  userId: string
  handle: string
  projectDir: string
  tokenHash: string
  hostname: string | null
}): Promise<HandleBindResult> {
  const { userId, handle, projectDir, tokenHash, hostname } = input
  return sql.begin(async (tx): Promise<HandleBindResult> => {
    const rows = await tx<{ id: string; project_dir: string | null; deleted_at: Date | null }[]>`
      SELECT id, project_dir, deleted_at FROM sessions
      WHERE user_id = ${userId} AND session_handle = ${handle}
      FOR UPDATE
    `
    const row = rows[0]
    if (!row) return { ok: false, reason: 'unknown_session_handle' }
    if (row.deleted_at) return { ok: false, reason: 'session_disconnected' }
    if (!row.project_dir || !sameDir(row.project_dir, projectDir)) {
      return { ok: false, reason: 'session_handle_dir_mismatch' }
    }
    await tx`
      UPDATE sessions
         SET token_hash = ${tokenHash},
             hostname = COALESCE(hostname, ${hostname}),
             last_activity = now()
       WHERE id = ${row.id}
    `
    return { ok: true, sessionId: row.id }
  }) as Promise<HandleBindResult>
}

/**
 * One primary-identity resolution per user at a time, held until `tx` ends. The
 * insert in findOrCreateAgentSessionV2 can name only one arbiter index (repo_key),
 * so without this, simultaneous first connects collide on the project_dir index
 * (23505) or deadlock between the two.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function lockSessionIdentity(tx: any, userId: string): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtext(${'session-identity:' + userId})::bigint)`
}
