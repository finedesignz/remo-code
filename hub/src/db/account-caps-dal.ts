// GOV-05: the caps an account sets for itself. NULL = not set. They only ever LOWER the hub's limits.
import { sql } from './postgres'

export interface AccountCaps {
  daily_tokens: number | null
  lifetime_injects: number | null
  timezone: string
}

export async function getAccountCaps(userId: string): Promise<AccountCaps> {
  const rows = await sql`
    SELECT policy_daily_token_cap::text AS daily, policy_lifetime_inject_cap::text AS lifetime, timezone
    FROM users WHERE id::text = ${userId} LIMIT 1
  `
  const r = rows[0] as { daily: string | null; lifetime: string | null; timezone: string | null } | undefined
  return {
    daily_tokens: r?.daily ? Number(r.daily) : null,
    lifetime_injects: r?.lifetime ? Number(r.lifetime) : null,
    timezone: r?.timezone || 'UTC',
  }
}

export async function setAccountCaps(
  userId: string,
  caps: { daily_tokens: number | null; lifetime_injects: number | null },
): Promise<void> {
  await sql`
    UPDATE users
       SET policy_daily_token_cap = ${caps.daily_tokens}, policy_lifetime_inject_cap = ${caps.lifetime_injects}
     WHERE id = ${userId}
  `
}
