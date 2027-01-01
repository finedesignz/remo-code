// The SPA is served outside Hono, and the feedback widget is used from other origins.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'session-secret-at-least-32-chars-long-x';

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { serveStatic } = await import('../src/static-files');
const { app } = await import('../src/index');

let dist: string;
beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), 'remo-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>x</title>');
  writeFileSync(join(dist, 'assets', 'a.js'), 'export {}');
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe('static files carry the security headers', () => {
  for (const [path, status] of [['/', 200], ['/some/spa/route', 200], ['/assets/a.js', 200], ['/..%2f..%2fetc/passwd', 403]] as const) {
    test(path, async () => {
      const res = await serveStatic(path, dist);
      expect(res.status).toBe(status);
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=');
      expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    });
  }

  test('keeps the cache rules and allows what the app loads', async () => {
    const page = await serveStatic('/', dist);
    expect(page.headers.get('Cache-Control')).toContain('no-cache');
    expect(page.headers.get('Permissions-Policy')).toContain('microphone=(self)');
    expect(page.headers.get('Content-Security-Policy')).toContain('https://avatars.githubusercontent.com');
    const asset = await serveStatic('/assets/a.js', dist);
    expect(asset.headers.get('Cache-Control')).toContain('immutable');
  });
});

describe('the feedback widget works from another site', () => {
  const origin = 'https://client.example';

  test('the script may be loaded cross-origin', async () => {
    const res = await app.request('/feedback-widget.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  test('the submit preflight allows any origin, without cookies', async () => {
    const res = await app.request('/api/feedback/fb_x', {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  test('every other API route still refuses that origin', async () => {
    for (const path of ['/api/sessions', '/api/feedback-keys']) {
      const res = await app.request(path, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
      });
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
  });
});
