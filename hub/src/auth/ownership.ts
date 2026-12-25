// Ownership checks for ids that arrive from outside and do not pass through a
// user-scoped DAL query on their way to an action.

import { sql } from '../db/postgres.ts'
import { getChannel } from '../ws/registry.ts'

/**
 * True when `sessionId` demonstrably belongs to someone other than `userId`.
 * The live channel answers when there is one; otherwise the sessions row does.
 * An id nobody owns is not "foreign": there is nothing behind it to act on.
 */
export async function isForeignSession(userId: string, sessionId: string): Promise<boolean> {
  const channel = getChannel(sessionId)
  if (channel?.userId) return channel.userId !== userId
  const rows = await sql<{ user_id: string }[]>`
    SELECT user_id FROM sessions WHERE id = ${sessionId} LIMIT 1
  `
  const owner = rows[0]?.user_id
  return !!owner && owner !== userId
}

/**
 * True when `supervisorId` belongs to someone other than `userId`, online or not.
 * Offline matters: work parked for a supervisor id is replayed when it reconnects.
 * An id that is not a supervisor row (or not a UUID) is not "foreign".
 */
export async function isForeignSupervisor(userId: string, supervisorId: string): Promise<boolean> {
  const rows = await sql<{ user_id: string }[]>`
    SELECT user_id FROM supervisors WHERE id::text = ${supervisorId} LIMIT 1
  `
  const owner = rows[0]?.user_id
  return !!owner && owner !== userId
}

/**
 * The account that runs this hub. Hub-wide credentials (the deploy token, the
 * GitHub gateway token, the GitHub App's full installation list) act on things
 * no per-account row can vouch for, so only this account may use them.
 *
 * Admins qualify. On a hub with no admin at all (accounts that predate roles),
 * the oldest account qualifies. Any error is the caller's error: fail closed.
 */
export async function isHubOperator(userId: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM users u
     WHERE u.id = ${userId}
       AND (
         u.role = 'admin'
         OR (
           NOT EXISTS (SELECT 1 FROM users a WHERE a.role = 'admin')
           AND u.id = (SELECT o.id FROM users o ORDER BY o.created_at ASC, o.id ASC LIMIT 1)
         )
       )
     LIMIT 1
  `
  return rows.length > 0
}
