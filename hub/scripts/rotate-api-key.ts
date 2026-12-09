/**
 * rotate-api-key — operator CLI to mint or rotate a user's API key WITHOUT the
 * browser (Settings → Credentials is otherwise the only path).
 *
 * WHY A SCRIPT AND NOT AN ENDPOINT: `/api/api-keys` is cookie-auth ONLY and an
 * api key must NEVER be able to mint an api key (privilege escalation — an
 * `ext:*`-only key could otherwise mint itself an `agent` key and spawn CLI
 * processes on a host; see hub/src/api/api-keys.ts and
 * hub/test/api-keys-scopes.test.ts). This script needs DATABASE_URL, i.e. it is
 * an operator-level action on the hub host, not something a leaked key can reach.
 *
 * It reuses the exact DAL/token/hash helpers the router uses, so the resulting
 * row is indistinguishable from a UI-minted key and the audit trail
 * (`auth_events.token_create`) is preserved.
 *
 * NOTE: the hub's in-process hot-swap (`pushKeyRotatedToUser`) does NOT run from
 * here. A tray app / purpose='host' supervisor that authenticated with the
 * rotated key will be rejected on its next connect — install the printed key on
 * that host yourself.
 *
 * Usage:
 *   bun run hub/scripts/rotate-api-key.ts rotate --user <email> --key-id <uuid>
 *   bun run hub/scripts/rotate-api-key.ts rotate --user <email> --prefix <remokey_…first-14-chars>
 *   bun run hub/scripts/rotate-api-key.ts mint   --user <email> (--scopes a,b | --legacy-full-access) [--name <n>] [--host]
 *   bun run hub/scripts/rotate-api-key.ts revoke --user <email> (--key-id <uuid> | --prefix <key_prefix>)
 *   bun run hub/scripts/rotate-api-key.ts list   --user <email>
 *
 * `revoke` mirrors the cookie-only `DELETE /api/api-keys/:id` (see
 * hub/src/api/api-keys.ts): it sets api_keys.revoked_at and records an
 * auth_events `token_delete` entry, WITHOUT minting a replacement — for a key
 * that should simply go away (e.g. a stray ext-scope key) rather than be
 * rotated.
 *
 * The plaintext key is printed ONCE to stdout and never stored.
 */

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) return null
  const v = process.argv[i + 1]
  return v && !v.startsWith('--') ? v : null
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`)
}

const TAG = '[rotate-api-key]'

function usage(): never {
  console.error(
    `${TAG} usage:\n` +
      `  rotate --user <email> (--key-id <uuid> | --prefix <key_prefix>)\n` +
      `  mint   --user <email> [--name <name>] (--scopes agent,ext:read,... | --legacy-full-access) [--host]\n` +
      `  revoke --user <email> (--key-id <uuid> | --prefix <key_prefix>)\n` +
      `  list   --user <email>`,
  )
  process.exit(2)
}

function prefixOf(rawKey: string): string {
  return rawKey.slice(0, 14)
}

async function main(): Promise<number> {
  const cmd = process.argv[2]
  const email = arg('user')
  if (!cmd || !email || !['rotate', 'mint', 'list', 'revoke'].includes(cmd)) usage()

  if (!process.env.DATABASE_URL) {
    console.error(`${TAG} DATABASE_URL is required (refusing to fall back to the localhost default)`)
    return 2
  }
  const dal = await import('../src/db/dal.ts')
  const { hashToken } = await import('../src/lib/crypto.ts')
  const { generateToken } = await import('../src/utils/token.ts')
  const { normalizeScopes, hasScope, SCOPE_AGENT } = await import('../src/auth/scopes.ts')

  const user = await dal.getUserByEmail(email!.toLowerCase().trim())
  if (!user) {
    console.error(`${TAG} no user with that email`)
    return 1
  }
  const userId: string = user.id

  if (cmd === 'list') {
    const keys = await dal.listApiKeys(userId)
    for (const k of keys as any[]) {
      console.log(`${k.id}\t${k.purpose}\t${k.key_prefix ?? '—'}\t${JSON.stringify(k.scopes)}\t${k.name}`)
    }
    console.log(`${TAG} ${keys.length} active key(s).`)
    return 0
  }

  if (cmd === 'rotate') {
    let keyId = arg('key-id')
    const prefix = arg('prefix')
    if (!keyId && !prefix) usage()
    if (!keyId) {
      const matches = (await dal.listApiKeys(userId) as any[]).filter((k) => k.key_prefix === prefix)
      if (matches.length !== 1) {
        console.error(`${TAG} prefix matched ${matches.length} active key(s); use --key-id`)
        return 1
      }
      keyId = matches[0].id
    }
    const existing = await dal.getApiKeyById(userId, keyId!)
    if (!existing) {
      console.error(`${TAG} no active key with that id for this user`)
      return 1
    }

    // Same sequence as POST /api/api-keys/:id/rotate: new secret, old revoked,
    // same name/purpose/scopes.
    const rawKey = generateToken('remokey_')
    const keyHash = await hashToken(rawKey)
    // Revoke + insert in ONE transaction: if the insert fails the old key stays
    // valid, so a rotation can never leave the user with no usable credential.
    const { sql } = await import('../src/db/postgres.ts')
    const key = await sql.begin(async (tx) => {
      const revoked = await tx`
        UPDATE api_keys SET revoked_at = now()
        WHERE id = ${keyId!} AND user_id = ${userId} AND revoked_at IS NULL
        RETURNING id
      `
      if (revoked.length !== 1) throw new Error('key no longer active')
      const rows = await tx`
        INSERT INTO api_keys (user_id, key_hash, name, purpose, scopes, key_prefix)
        VALUES (${userId}, ${keyHash}, ${existing.name}, ${existing.purpose}, ${existing.scopes ?? null}, ${prefixOf(rawKey)})
        RETURNING id
      `
      return rows[0]
    })
    try {
      await dal.recordAuthEvent({
        userId,
        eventType: 'token_create',
        ip: null,
        userAgent: 'cli:rotate-api-key',
        metadata: { key_id: key.id, rotated_from: keyId, purpose: existing.purpose, via: 'cli' },
      })
    } catch (e) { console.error(`${TAG} WARNING: audit event not recorded:`, (e as Error)?.message ?? e) }

    console.log(`${TAG} rotated ${keyId} -> ${key.id} (purpose=${existing.purpose})`)
    if (existing.purpose === 'supervisor' || existing.purpose === 'host') {
      console.log(`${TAG} NOTE: no hot-swap from the CLI — install this key on the host that used the old one.`)
    }
    console.log(`${TAG} new key (shown once):`)
    console.log(rawKey)
    return 0
  }

  if (cmd === 'revoke') {
    let keyId = arg('key-id')
    const prefix = arg('prefix')
    if (!keyId && !prefix) usage()
    if (!keyId) {
      const matches = (await dal.listApiKeys(userId) as any[]).filter((k) => k.key_prefix === prefix)
      if (matches.length !== 1) {
        console.error(`${TAG} prefix matched ${matches.length} active key(s); use --key-id`)
        return 1
      }
      keyId = matches[0].id
    }
    const revoked = await dal.revokeApiKeyById(userId, keyId!)
    if (!revoked) {
      console.error(`${TAG} no active key with that id for this user`)
      return 1
    }
    try {
      await dal.recordAuthEvent({
        userId,
        eventType: 'token_delete',
        ip: null,
        userAgent: 'cli:rotate-api-key',
        metadata: { key_id: keyId, via: 'cli' },
      })
    } catch (e) { console.error(`${TAG} WARNING: audit event not recorded:`, (e as Error)?.message ?? e) }
    console.log(`${TAG} revoked ${keyId} (purpose=${revoked.purpose}) — no replacement minted.`)
    if (revoked.purpose === 'supervisor' || revoked.purpose === 'host') {
      console.log(`${TAG} NOTE: no hot-swap from the CLI — any host still using this key will fail auth on its next connect.`)
    }
    return 0
  }

  // mint — mirrors POST /api/api-keys purpose rules.
  // A present-but-empty/missing --scopes value must NOT fall through to null scopes
  // (= legacy full access); a typo like `--scopes --host` would otherwise mint a
  // full-access supervisor key. Null scopes need the explicit --legacy-full-access.
  const scopesList = arg('scopes') ? arg('scopes')!.split(',').map((s) => s.trim()).filter(Boolean) : []
  if (flag('scopes') && scopesList.length === 0) {
    console.error(`${TAG} --scopes needs a non-empty comma-separated value`)
    return 1
  }
  if (!flag('scopes') && !flag('legacy-full-access')) {
    console.error(`${TAG} mint needs --scopes a,b or the explicit --legacy-full-access`)
    return 1
  }
  const norm = normalizeScopes(scopesList.length ? scopesList : null)
  if (!norm.ok) {
    console.error(`${TAG} ${norm.error}`)
    return 1
  }
  const scopes = norm.scopes
  const host = flag('host')
  const agent = hasScope(scopes, SCOPE_AGENT)
  if (host && !agent) {
    console.error(`${TAG} host keys require the agent scope`)
    return 1
  }
  const purpose = host ? 'host' : agent ? 'supervisor' : 'external'
  const name = (arg('name') || (host ? 'Cloud host' : purpose === 'supervisor' ? 'Supervisor' : 'External key')).slice(0, 64)

  const rawKey = generateToken('remokey_')
  const keyHash = await hashToken(rawKey)
  const key = await dal.createApiKey(userId, keyHash, name, { purpose, scopes, keyPrefix: prefixOf(rawKey) })
  try {
    await dal.recordAuthEvent({
      userId,
      eventType: 'token_create',
      ip: null,
      userAgent: 'cli:rotate-api-key',
      metadata: { key_id: key.id, name, purpose, scopes, via: 'cli' },
    })
  } catch (e) { console.error(`${TAG} WARNING: audit event not recorded:`, (e as Error)?.message ?? e) }

  console.log(`${TAG} minted ${key.id} (purpose=${purpose}, scopes=${JSON.stringify(scopes)})`)
  if (purpose === 'supervisor') {
    console.log(`${TAG} NOTE: the previous supervisor key was revoked (at-most-one-active); no hot-swap from the CLI.`)
  }
  console.log(`${TAG} new key (shown once):`)
  console.log(rawKey)
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`${TAG} FAILED:`, err?.message ?? err)
    process.exit(1)
  })
