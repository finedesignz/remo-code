/**
 * The hub takes a caller's address only from headers its proxy sets.
 *
 * Production is Coolify's Traefik with no trusted upstream: it drops any
 * X-Real-IP / X-Forwarded-For the client sends and writes its own. It passes
 * CF-Connecting-IP through untouched and there is no Cloudflare in front, so
 * that header is whatever the caller typed. Per-address limits and IP
 * allowlists must not read it.
 *
 * Drives the REAL app from hub/src/index.ts (import does not start the server).
 * Every request here is refused before it reaches the database.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'session-secret-at-least-32-chars-long-x';
process.env.MAGIC_LINK_SECRET = process.env.MAGIC_LINK_SECRET || 'magic-link-secret-at-least-32-chars-x';
process.env.TITANIUM_KEYGEN_API_URL = process.env.TITANIUM_KEYGEN_API_URL || 'https://keygen.titaniumlabs.us';
process.env.TITANIUM_KEYGEN_ACCOUNT_ID = process.env.TITANIUM_KEYGEN_ACCOUNT_ID || 'acct_test_0000000000';
process.env.TITANIUM_KEYGEN_PRODUCT_ID = process.env.TITANIUM_KEYGEN_PRODUCT_ID || 'prod_test_remo';

import { describe, test, expect, beforeEach, afterAll } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { __setRateLimitBackendForTesting } from '../src/middleware/rate-limit';

const { app } = await import('../src/index.ts');

// `path` takes the request number, for routes whose other bucket the caller can vary.
const PER_ADDRESS = [
  { name: 'login', method: 'POST', path: () => '/auth/confirm', limit: 10 },
  { name: 'chat', method: 'GET', path: () => '/api/chat/sessions', limit: 120 },
  { name: 'error intake', method: 'POST', path: () => '/api/sentry/p1/store/', limit: 600 },
  { name: 'feedback', method: 'GET', path: (i: number) => `/api/feedback/fb_${i}`, limit: 10 },
];

beforeEach(() => {
  const counts = new Map<string, number>();
  __setRateLimitBackendForTesting({
    async incr(key) {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n;
    },
  });
});
afterAll(() => __setRateLimitBackendForTesting(null));

describe('per-address limits', () => {
  for (const r of PER_ADDRESS) {
    test(`${r.name}: a new cf-connecting-ip on every request still runs out`, async () => {
      const send = async (i: number) =>
        (await app.request(r.path(i), {
          method: r.method,
          headers: { 'x-real-ip': '203.0.113.7', 'cf-connecting-ip': `10.${i >> 8}.${i & 255}.1` },
        })).status;
      for (let i = 0; i < r.limit; i++) expect(await send(i)).not.toBe(429);
      expect(await send(r.limit)).toBe(429);
    });
  }
});

describe('cf-connecting-ip', () => {
  // Also covers what a request test cannot reach cheaply: the WebSocket
  // connection cap inside Bun.serve and the addresses written to audit logs.
  test('is read by no hub source file', () => {
    const src = join(import.meta.dir, '../src');
    const readers = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => /['"]cf-connecting-ip['"]/i.test(readFileSync(join(src, f), 'utf8')));
    expect(readers).toEqual([]);
  });
});
