// TENANT-04 (AUTH-01): the operator adds and disables accounts. There is no delete.

import { sql } from './postgres.ts'
import { LINK_LOCK_KEY } from './titanium-link-dal.ts'

export interface Account {
  id: string
  email: string
  role: string
  created_at: Date
  disabled_at: Date | null
}

export async function listAccounts(): Promise<Account[]> {
  return sql<Account[]>`SELECT id, email, role, created_at, disabled_at FROM users ORDER BY created_at, id`
}

/** Null when an account already has this email. The first hosted sign-in links it. */
export async function addAccount(email: string): Promise<Account | null> {
  const normalized = email.trim().toLowerCase()
  return sql.begin(async (tx) => {
    // The login link's lock: the unique index on users.email is case-sensitive.
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LINK_LOCK_KEY}))`
    const taken = await tx`SELECT 1 FROM users WHERE lower(btrim(email)) = ${normalized}`
    if (taken.length > 0) return null
    const [row] = await tx<Account[]>`
      INSERT INTO users (email, password_hash, role) VALUES (${normalized}, NULL, 'user')
      RETURNING id, email, role, created_at, disabled_at
    `
    return row!
  }) as Promise<Account | null>
}

/** For the places that act for an account without looking up one of its keys or sessions. */
export async function isAccountDisabled(userId: string): Promise<boolean> {
  const rows = await sql<{ disabled_at: Date | null }[]>`SELECT disabled_at FROM users WHERE id = ${userId}`
  return !!rows[0]?.disabled_at
}

/**
 * Disabling is recorded before credentials are revoked: from then on no login links, no dashboard session and
 * no api key verifies, so one minted in between is dead too. Enabling drops whatever was minted in between,
 * so it cannot come back to life. The Telegram chat is unlinked because it acts for the account without a
 * session or a key.
 *
 * The actor is re-checked under the login link's lock, so two admins disabling each other cannot both win.
 */
export async function setAccountDisabled(
  userId: string,
  disabled: boolean,
  actorId: string,
): Promise<Account | null | 'actor_disabled'> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LINK_LOCK_KEY}))`
    const actor = await tx<{ disabled_at: Date | null }[]>`SELECT disabled_at FROM users WHERE id = ${actorId}`
    if (actor[0]?.disabled_at) return 'actor_disabled' as const
    if (!disabled) {
      await tx`UPDATE api_keys SET revoked_at = now()
                WHERE user_id = ${userId} AND revoked_at IS NULL
                  AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId} AND u.disabled_at IS NOT NULL)`
      await tx`DELETE FROM auth_sessions
                WHERE user_id = ${userId}
                  AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId} AND u.disabled_at IS NOT NULL)`
    }
    const [row] = await tx<Account[]>`
      UPDATE users SET
        disabled_at = CASE WHEN ${disabled} THEN COALESCE(disabled_at, now()) END,
        telegram_chat_id = CASE WHEN ${disabled} THEN NULL ELSE telegram_chat_id END,
        telegram_link_code = CASE WHEN ${disabled} THEN NULL ELSE telegram_link_code END,
        updated_at = now()
      WHERE id = ${userId}
      RETURNING id, email, role, created_at, disabled_at
    `
    return row ?? null
  }) as Promise<Account | null | 'actor_disabled'>
}
