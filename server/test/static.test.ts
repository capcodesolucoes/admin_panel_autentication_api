import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { AuthClient } from '../src/auth-client.js';
import { loadConfig } from '../src/config.js';
import { MemorySessionStore } from '../src/session/memory-store.js';

const INDEX = '<!doctype html><html><body><div id="root"></div></body></html>';

describe('static files and SPA fallback', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'admin-static-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), INDEX);
    writeFileSync(join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
    const config = loadConfig({
      AUTH_API_URL: 'http://127.0.0.1:1',
      SESSION_KEY: 'ab'.repeat(32),
      DATABASE_URL: 'postgres://x',
      STATIC_DIR: dir,
    });
    app = buildApp({ config, store: new MemorySessionStore(), auth: new AuthClient(config.authApiUrl), logger: false });
    await app.ready();
  });
  afterAll(() => app.close());

  it('GET /admin/ serves index.html', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(INDEX);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /admin redirects to /admin/', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/admin/');
  });

  it('GET /admin/aplicacoes falls back to index.html', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/aplicacoes/abc?x=1' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(INDEX);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('serves hashed assets as immutable', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/assets/index-abc123.js' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('missing asset (has extension) is a plain 404, not index.html', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/assets/missing.js' });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('root');
  });

  it('GET /admin/health returns 200 without session', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('GET /admin/api/unknown returns 404 JSON, not index.html', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/api/unknown' });
    // Unauthenticated: the session hook answers first.
    expect([401, 404]).toContain(res.statusCode);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).not.toContain('<html');
  });

  it('non-GET under /admin/ that is unmatched is 404 JSON', async () => {
    const res = await app.inject({ method: 'POST', url: '/admin/nada' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'NOT_FOUND' });
  });

  it('HTML responses carry security headers', async () => {
    for (const url of ['/admin/', '/admin/qualquer']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe(
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
  });

  it('JSON API responses also get nosniff and no framing', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});
