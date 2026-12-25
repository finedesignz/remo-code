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

/**
 * Disabling is recorded before credentials are revoked: from then on no login links and no dashboard session
 * verifies, so one minted in between is dead too. The Telegram chat is unlinked because it acts for the account
 * without a session or a key.
 */
export async function setAccountDisabled(userId: string, disabled: boolean): Promise<Account | null> {
  const [row] = await sql<Account[]>`
    UPDATE users SET
      disabled_at = CASE WHEN ${disabled} THEN COALESCE(disabled_at, now()) END,
      telegram_chat_id = CASE WHEN ${disabled} THEN NULL ELSE telegram_chat_id END,
      telegram_link_code = CASE WHEN ${disabled} THEN NULL ELSE telegram_link_code END,
      updated_at = now()
    WHERE id = ${userId}
    RETURNING id, email, role, created_at, disabled_at
  `
  return row ?? null
}
