/**
 * Rate limits on the Bearer-key routes (/api/plugin, /api/ext, /api/cloud-hook,
 * /api/quota) hold against a caller who changes the Authorization header.
 *
 * These limiters run before the key is checked and were keyed only on a prefix
 * of that header, which the caller chooses: every new value got a new window.
 * Drives the REAL app from hub/src/index.ts (import does not start the server).
 * The headers are not valid Bearer keys, so no request reaches the database.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'session-secret-at-least-32-chars-long-x';
process.env.MAGIC_LINK_SECRET = process.env.MAGIC_LINK_SECRET || 'magic-link-secret-at-least-32-chars-x';
process.env.TITANIUM_KEYGEN_API_URL = process.env.TITANIUM_KEYGEN_API_URL || 'https://keygen.titaniumlabs.us';
process.env.TITANIUM_KEYGEN_ACCOUNT_ID = process.env.TITANIUM_KEYGEN_ACCOUNT_ID || 'acct_test_0000000000';
process.env.TITANIUM_KEYGEN_PRODUCT_ID = process.env.TITANIUM_KEYGEN_PRODUCT_ID || 'prod_test_remo';

import { describe, test, expect, beforeEach, afterAll } from 'bun:test';
import { __setRateLimitBackendForTesting } from '../src/middleware/rate-limit';

const { app } = await import('../src/index.ts');

// `perKey` is the limit for one header value, `perSource` for one client address.
const SURFACES = [
  { path: '/api/plugin/whoami', method: 'GET', perKey: 30, perSource: 300 },
  { path: '/api/ext/sessions', method: 'GET', perKey: 30, perSource: 300 },
  { path: '/api/cloud-hook/reply', method: 'POST', perKey: 120, perSource: 1200 },
  { path: '/api/quota/snapshot', method: 'POST', perKey: 120, perSource: 1200 },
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

async function send(s: (typeof SURFACES)[number], headers: Record<string, string>): Promise<number> {
  const res = await app.request(s.path, { method: s.method, headers });
  return res.status;
}

describe('Bearer-key route rate limits', () => {
  for (const s of SURFACES) {
    test(`${s.path}: a new header on every request still runs out`, async () => {
      for (let i = 0; i < s.perSource; i++) {
        const status = await send(s, { authorization: `junk-${i}`, 'x-real-ip': '203.0.113.7' });
        if (status === 429) throw new Error(`limited early, at request ${i + 1}`);
      }
      expect(await send(s, { authorization: 'junk-last', 'x-real-ip': '203.0.113.7' })).toBe(429);
      // Another client address is unaffected.
      expect(await send(s, { authorization: 'junk-other', 'x-real-ip': '198.51.100.9' })).not.toBe(429);
    });

    test(`${s.path}: a client-sent cf-connecting-ip does not open a new window`, async () => {
      for (let i = 0; i < s.perSource; i++) {
        await send(s, { authorization: `junk-${i}`, 'x-real-ip': '203.0.113.7', 'cf-connecting-ip': `10.0.${i}.1` });
      }
      const status = await send(s, { authorization: 'junk-last', 'x-real-ip': '203.0.113.7', 'cf-connecting-ip': '10.9.9.9' });
      expect(status).toBe(429);
    });

    test(`${s.path}: one header value keeps its own lower limit`, async () => {
      for (let i = 0; i < s.perKey; i++) {
        expect(await send(s, { authorization: 'junk-same', 'x-real-ip': '203.0.113.7' })).not.toBe(429);
      }
      expect(await send(s, { authorization: 'junk-same', 'x-real-ip': '203.0.113.7' })).toBe(429);
    });
  }
});
