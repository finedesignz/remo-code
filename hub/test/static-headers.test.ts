// The SPA is served outside Hono, and the feedback widget is used from other origins.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-32-chars-long-aaaaaaaa';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'session-secret-at-least-32-chars-long-x';

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { serveStatic } = await import('../src/static-files');
const { app } = await import('../src/index');

let root: string;
let dist: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'remo-static-'));
  dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  mkdirSync(join(root, 'dist-old'));
  writeFileSync(join(root, 'dist-old', 'k.txt'), 'sibling');
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>x</title>');
  writeFileSync(join(dist, 'assets', 'a.js'), 'export {}');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('static files carry the security headers', () => {
  for (const [path, status] of [['/', 200], ['/some/spa/route', 200], ['/assets/a.js', 200], ['/..%2f..%2fetc/passwd', 403], ['/..%2fdist-old%2fk.txt', 403], ['/%ff', 400], ['/%', 400], ['/%00', 400]] as const) {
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
    expect(asset.headers.get('Content-Type')).toContain('javascript');
    expect(page.headers.get('Content-Type')).toContain('text/html');
  });

  // serveStatic only helps if the server hands static requests to it.
  test('the server serves the web app through serveStatic', () => {
    const index = readFileSync(join(import.meta.dir, '..', 'src', 'index.ts'), 'utf8');
    expect(index).toContain('return serveStatic(url.pathname, webDist)');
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

  test('the submit response itself can be read by that origin', async () => {
    const res = await app.request('/api/feedback/fb_x', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: '{"comment":"x"}',
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  // The token is in the embedding page's HTML, so anyone can send to it.
  test('one address over its limit does not lock the widget for others', async () => {
    const send = (ip: string) =>
      app.request('/api/feedback/fb_lockout', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: '{"comment":"x"}',
      });
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await send('203.0.113.7')).status;
    expect(last).toBe(429);
    expect((await send('198.51.100.9')).status).not.toBe(429);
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
