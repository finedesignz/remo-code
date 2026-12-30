// Phase 07-G: admin endpoints. Mounted at /api/admin under requireAdmin().
//
// Endpoints:
//   POST /api/admin/users/:id/revoke-sessions
//     - Revokes ALL active api_keys + deletes ALL auth_sessions for the user.
//     - Re-auth gated (requireRecentAuth in index.ts).
//     - Audits session_revoked with counts.
//   GET  /api/admin/users                 - list accounts
//   POST /api/admin/users {email}         - add an account; its first hosted sign-in links it
//   POST /api/admin/users/:id/disable     - no sign-in, sessions + keys revoked, live sockets closed
//   POST /api/admin/users/:id/enable      - sign-in works again; revoked keys stay revoked

import { Hono } from 'hono';
import { z } from 'zod';
import { addAccount, listAccounts, setAccountDisabled } from '../db/accounts-dal';
import { closeAgentSocketsForUser, closeClientsForUser, getChannel, listOnlineAgentSessionsForUser } from '../ws/registry';
import { getSupervisor, listOnlineSupervisorIdsForUser } from '../ws/supervisor-registry';
import { revokeAllUserCredentials, recordAuthEvent } from '../db/dal';
import { sourceIpFromHeaders } from '../lib/cidr.ts';

export const adminRouter = new Hono();

function ipOf(c: any): string | null {
  return sourceIpFromHeaders(c.req.raw.headers);
}

adminRouter.post('/users/:id/revoke-sessions', async (c) => {
  const targetUserId = c.req.param('id');
  const actorId = c.get('userId') as string;
  if (!targetUserId) return c.json({ error: 'missing_user_id' }, 400);

  const counts = await revokeAllUserCredentials(targetUserId);

  try {
    await recordAuthEvent({
      userId: targetUserId,
      eventType: 'session_revoked',
      ip: ipOf(c),
      userAgent: c.req.header('user-agent') ?? null,
      metadata: { actor_user_id: actorId, ...counts },
    });
  } catch {}

  return c.json({ ok: true, ...counts });
});

adminRouter.get('/users', async (c) => c.json({ users: await listAccounts() }));

const addBody = z.object({ email: z.string().trim().toLowerCase().email().max(320) });

adminRouter.post('/users', async (c) => {
  const parsed = addBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_email' }, 400);
  const user = await addAccount(parsed.data.email);
  if (!user) return c.json({ error: 'account_exists' }, 409);
  try {
    await recordAuthEvent({
      userId: user.id, eventType: 'account_added', ip: ipOf(c), userAgent: c.req.header('user-agent') ?? null,
      metadata: { actor_user_id: c.get('userId') as string },
    });
  } catch {}
  return c.json({ user }, 201);
});

/** A revoked key stops the next connect; a socket that is already open has to be closed. */
function closeSockets(userId: string): void {
  const sockets = [
    ...listOnlineSupervisorIdsForUser(userId).map((id) => getSupervisor(id)?.ws),
    ...listOnlineAgentSessionsForUser(userId).map((id) => getChannel(id)?.ws),
  ];
  for (const ws of sockets) {
    try { ws?.close(4003, 'account_disabled'); } catch {}
  }
  closeAgentSocketsForUser(userId, 4003, 'account_disabled');
  closeClientsForUser(userId, 4003, 'account_disabled');
}

const userIdParam = z.string().uuid();

for (const action of ['disable', 'enable'] as const) {
  adminRouter.post(`/users/:id/${action}`, async (c) => {
    const id = userIdParam.safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'not_found' }, 404);
    const actorId = c.get('userId') as string;
    // Otherwise the only operator could lock themselves out for good.
    if (action === 'disable' && id.data === actorId) return c.json({ error: 'cannot_disable_self' }, 409);
    const user = await setAccountDisabled(id.data, action === 'disable', actorId);
    if (user === 'actor_disabled') return c.json({ error: 'account_disabled' }, 403);
    if (!user) return c.json({ error: 'not_found' }, 404);
    let counts = {};
    if (action === 'disable') {
      // The account is already refused everywhere; open sockets close even if the revoke fails.
      try {
        counts = await revokeAllUserCredentials(user.id);
      } finally {
        closeSockets(user.id);
      }
    }
    try {
      await recordAuthEvent({
        userId: user.id, eventType: `account_${action}d`, ip: ipOf(c), userAgent: c.req.header('user-agent') ?? null,
        metadata: { actor_user_id: actorId, ...counts },
      });
    } catch {}
    return c.json({ user, ...counts });
  });
}
