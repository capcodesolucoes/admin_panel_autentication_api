import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { AuthClient } from '../src/auth-client.js';
import { loadConfig } from '../src/config.js';
import { MemorySessionStore } from '../src/session/memory-store.js';
import { makeHarness } from './helpers.js';

let H: Awaited<ReturnType<typeof makeHarness>> | undefined;
afterEach(async () => {
  await H?.close();
  H = undefined;
});

const upstreamApi = () =>
  H!.fake.calls.filter((c) => c.path.includes('/authentication_api/api/v1/') && !c.path.includes('/auth/'));

describe('session gate keys off the routed path', () => {
  it.each([
    ['GET', '/admin/%61pi/session'],
    ['DELETE', '/admin/%61pi/session'],
    ['POST', '/admin/%61pi/session/mfa-setup'],
    ['POST', '/admin/%61pi/session/mfa-setup/verify'],
    ['GET', '/admin/api/sessio%6e'],
    ['GET', '/admin/%61pi/auth/users'],
    ['GET', '/admin/api/session/'],
    // light-my-request drops '#...' before the app sees it, so this equals the bare path.
    ['GET', '/admin/api/session#frag'],
    ['HEAD', '/admin/api/session'],
    ['HEAD', '/admin/api/auth/users'],
  ])('%s %s without a session is 401 SESSION_EXPIRED, never a 500', async (method, url) => {
    H = await makeHarness({ role: 'ADMIN', mfa: true });
    const res = await H.app.inject({ method: method as 'GET', url });
    expect(res.statusCode).toBe(401);
    if (method !== 'HEAD') expect(res.json()).toEqual({ code: 'SESSION_EXPIRED' });
    expect(res.body).not.toMatch(/Cannot read|undefined/);
  });

  it.each(['/admin//api/session', '/admin/api//session', '//admin/api/session'])(
    'GET %s never reaches a handler without a session',
    async (url) => {
      H = await makeHarness({ role: 'ADMIN', mfa: true });
      const res = await H.app.inject({ method: 'GET', url });
      expect([401, 403, 404]).toContain(res.statusCode);
      expect(res.body).not.toMatch(/Cannot read|csrfToken/);
    },
  );

  it.each(['/admin/api/aut%68/users', '/admin/%61pi/auth/users', '/admin/api/auth/%75sers'])(
    'an enrollment session cannot reach the proxy through %s (403 MFA_REQUIRED)',
    async (url) => {
      H = await makeHarness({ role: 'ADMIN', mfa: false });
      const { sid } = await H.enrollmentSession();
      const res = await H.app.inject({ method: 'GET', url, cookies: { admin_session: sid } });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ code: 'MFA_REQUIRED' });
      expect(upstreamApi()).toHaveLength(0);
    },
  );

  it('an enrollment session is limited to its own routes (any other /admin/api route is MFA_REQUIRED)', async () => {
    H = await makeHarness({ role: 'ADMIN', mfa: false });
    const { sid, csrf } = await H.enrollmentSession();
    const ok = await H.app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: sid } });
    expect(ok.statusCode).toBe(200);
    const res = await H.app.inject({
      method: 'PATCH',
      url: '/admin/api/auth/users/u2',
      payload: { role: 'ADMIN' },
      cookies: { admin_session: sid },
      headers: { 'x-csrf-token': csrf },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ code: 'MFA_REQUIRED' });
  });

  it('an active session using an encoded prefix gets 404 NOT_ALLOWED and auth is not called', async () => {
    H = await makeHarness({ role: 'ADMIN', mfa: true });
    const { sid } = await H.activeSession();
    for (const url of ['/admin/api/aut%68/users', '/admin/%61pi/auth/users']) {
      const res = await H.app.inject({ method: 'GET', url, cookies: { admin_session: sid } });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ code: 'NOT_ALLOWED' });
    }
    expect(upstreamApi()).toHaveLength(0);
  });

  it('an active session reaches GET /admin/%61pi/session handler only after the gate (200)', async () => {
    H = await makeHarness({ role: 'ADMIN', mfa: true });
    const { sid } = await H.activeSession();
    const res = await H.app.inject({ method: 'GET', url: '/admin/%61pi/session', cookies: { admin_session: sid } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'active' });
  });

  it('a CSRF-exempt route is exempt only for its real method: DELETE via encoded path still needs CSRF', async () => {
    H = await makeHarness({ role: 'ADMIN', mfa: true });
    const { sid } = await H.activeSession();
    const res = await H.app.inject({ method: 'DELETE', url: '/admin/%61pi/session', cookies: { admin_session: sid } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ code: 'CSRF' });
  });
});

describe('errors do not leak', () => {
  it('an unexpected error is a generic 500 without the message', async () => {
    const config = loadConfig({ AUTH_API_URL: 'http://127.0.0.1:1', SESSION_KEY: 'ab'.repeat(32), DATABASE_URL: 'postgres://x' });
    const app = buildApp({ config, store: new MemorySessionStore(), auth: new AuthClient(config.authApiUrl), logger: false });
    app.get('/admin/__boom', async () => {
      throw new Error('Cannot read properties of null (reading "secretThing")');
    });
    await app.ready();
    const res = await app.inject({ method: 'GET', url: '/admin/__boom' });
    await app.close();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ code: 'INTERNAL_ERROR' });
  });

  it('invalid JSON on login is 400 BAD_REQUEST without parser details', async () => {
    H = await makeHarness({ role: 'ADMIN', mfa: true });
    const res = await H.app.inject({
      method: 'POST',
      url: '/admin/api/session/login',
      payload: '{"email":',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'BAD_REQUEST' });
  });
});

describe('security headers', () => {
  it('HSTS is on every response; /admin/api responses are no-store', async () => {
    H = await makeHarness({ role: 'ADMIN', mfa: true });
    const { sid } = await H.activeSession();
    const health = await H.app.inject({ method: 'GET', url: '/admin/health' });
    expect(health.headers['strict-transport-security']).toBe('max-age=31536000');
    for (const r of [
      await H.app.inject({ method: 'GET', url: '/admin/api/session' }),
      await H.app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: sid } }),
      await H.app.inject({ method: 'GET', url: '/admin/api/auth/admin/products/p1', cookies: { admin_session: sid } }),
      await H.app.inject({ method: 'GET', url: '/admin/api/nope', cookies: { admin_session: sid } }),
      await H.app.inject({ method: 'POST', url: '/admin/api/session/login', payload: { email: 'a@b.c', password: 'x' } }),
    ]) {
      expect(r.headers['strict-transport-security']).toBe('max-age=31536000');
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('clearing admin_session and admin_mfa uses the same attributes as setting them', async () => {
    H = await makeHarness({ role: 'ADMIN', mfa: true });
    const expired = await H.app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: 'nope' } });
    const mfa = await H.app.inject({
      method: 'POST',
      url: '/admin/api/session/mfa',
      payload: { code: '123456', method: 'TOTP' },
      cookies: { admin_mfa: 'garbage' },
    });
    for (const [res, name] of [
      [expired, 'admin_session'],
      [mfa, 'admin_mfa'],
    ] as const) {
      const raw = res.headers['set-cookie'];
      const h = (Array.isArray(raw) ? raw : [String(raw)]).find((c) => c.startsWith(`${name}=`))!;
      expect(h).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
      expect(h).toMatch(/HttpOnly/);
      expect(h).toMatch(/Secure/);
      expect(h).toMatch(/SameSite=Strict/);
      expect(h).toMatch(/Path=\/admin(;|$)/);
    }
  });
});
