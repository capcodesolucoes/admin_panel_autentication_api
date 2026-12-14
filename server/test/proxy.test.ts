import { afterEach, describe, expect, it } from 'vitest';
import { makeHarness } from './helpers.js';
import type { FakeAuthOptions } from './fake-auth.js';

let H: Awaited<ReturnType<typeof makeHarness>>;
afterEach(() => H?.close());

async function setup(opts: FakeAuthOptions = { role: 'ADMIN', mfa: true }) {
  H = await makeHarness(opts);
  const { sid, csrf } = await H.activeSession();
  const call = (method: string, url: string, extra: { payload?: unknown; headers?: Record<string, string> } = {}) =>
    H.app.inject({
      method: method as 'GET',
      url,
      payload: extra.payload as object | undefined,
      cookies: { admin_session: sid },
      headers: { 'x-csrf-token': csrf, ...(extra.headers ?? {}) },
    });
  const upstream = () => H.fake.calls.filter((c) => c.path.includes('/authentication_api/api/v1/') && !c.path.includes('/auth/'));
  return { sid, csrf, call, upstream };
}

describe('proxy', () => {
  it('allowed route is forwarded with Bearer access token and If-Match', async () => {
    const { call, upstream } = await setup();
    const res = await call('PATCH', '/admin/api/auth/admin/applications/app-1', {
      payload: { name: 'X' },
      headers: { 'if-match': 'W/"v0"' },
    });
    expect(res.statusCode).toBe(200);
    const [c] = upstream();
    expect(c.method).toBe('PATCH');
    expect(c.path).toBe('/authentication_api/api/v1/admin/applications/app-1');
    expect(String(c.headers.authorization)).toMatch(/^Bearer ey/);
    expect(c.headers['if-match']).toBe('W/"v0"');
    expect(c.body).toEqual({ name: 'X' });
  });

  it('query string is forwarded', async () => {
    const { call, upstream } = await setup();
    await call('GET', '/admin/api/auth/users?role=ADMIN&search=ana&page=2&limit=10');
    expect(upstream()[0].path).toBe('/authentication_api/api/v1/users?role=ADMIN&search=ana&page=2&limit=10');
  });

  it('ETag from auth is returned to the browser', async () => {
    const { call } = await setup();
    const res = await call('GET', '/admin/api/auth/admin/products/p1');
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('W/"v1"');
    expect(res.json().ok).toBe(true);
  });

  it.each([
    ['DELETE', '/admin/api/auth/users/1'],
    ['GET', '/admin/api/auth/organizations'],
    ['POST', '/admin/api/auth/users'],
    ['DELETE', '/admin/api/auth/admin/applications/a'],
    ['GET', '/admin/api/auth/admin/applications/a/b/history'],
    ['GET', '/admin/api/auth/users/..'],
    ['GET', '/admin/api/auth/users/%2e%2e'],
    ['GET', '/admin/api/auth/admin/applications/%2E%2E'],
    ['GET', '/admin/api/auth/users/a%2Fb'],
  ])('route outside the list returns 404 NOT_ALLOWED and auth is not called: %s %s', async (method, url) => {
    const { call, upstream } = await setup();
    const res = await call(method, url);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'NOT_ALLOWED' });
    expect(upstream()).toHaveLength(0);
  });

  it('PATCH /users/:id accepts only role', async () => {
    const { call, upstream } = await setup();
    const bad = await call('PATCH', '/admin/api/auth/users/u1', { payload: { role: 'ADMIN', email: 'x@y' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ code: 'ROLE_ONLY' });
    expect(upstream()).toHaveLength(0);
    const ok = await call('PATCH', '/admin/api/auth/users/u1', { payload: { role: 'ADMIN' } });
    expect(ok.statusCode).toBe(200);
    expect(upstream()).toHaveLength(1);
  });

  it('PATCH /users/:id from the browser is sent upstream as PUT /users/:id (auth has no PATCH)', async () => {
    const { call, upstream } = await setup();
    const res = await call('PATCH', '/admin/api/auth/users/u1', { payload: { role: 'ADMIN' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: 'u1', role: 'ADMIN' });
    const [c] = upstream();
    expect(c.method).toBe('PUT');
    expect(c.path).toBe('/authentication_api/api/v1/users/u1');
    expect(c.body).toEqual({ role: 'ADMIN' });
  });

  it('PUT /users/:id from the browser is not allowed (only the PATCH facade is)', async () => {
    const { call, upstream } = await setup();
    const res = await call('PUT', '/admin/api/auth/users/u1', { payload: { role: 'ADMIN' } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'NOT_ALLOWED' });
    expect(upstream()).toHaveLength(0);
  });

  it('HEAD on the proxy is not allowed and auth is not called', async () => {
    const { call, upstream } = await setup();
    const res = await call('HEAD', '/admin/api/auth/users');
    expect(res.statusCode).toBe(404);
    expect(upstream()).toHaveLength(0);
  });


  it('401 from auth triggers one refresh and a retry with the new token; tokens are updated in the store', async () => {
    const { call, upstream, sid } = await setup({ role: 'ADMIN', mfa: true, expireLoginTokens: true });
    const before = (await H.store.get(sid, H.h.clock))!;
    const res = await call('GET', '/admin/api/auth/admin/applications');
    expect(res.statusCode).toBe(200);
    expect(H.fake.calls.filter((c) => c.path.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(H.fake.calls.find((c) => c.path.endsWith('/auth/refresh'))!.body).toEqual({ refreshToken: 'refresh-1' });
    const ups = upstream();
    expect(ups).toHaveLength(2);
    expect(ups[1].headers.authorization).not.toBe(ups[0].headers.authorization);
    const after = (await H.store.get(sid, H.h.clock))!;
    expect(after.accessToken).not.toBe(before.accessToken);
    expect(after.refreshToken).toBe('refresh-2');
    expect(`Bearer ${after.accessToken}`).toBe(ups[1].headers.authorization);
  });

  it('second 401 after the retry returns 401 SESSION_EXPIRED and destroys the session', async () => {
    const { call, sid } = await setup({ role: 'ADMIN', mfa: true, alwaysUnauthorized: true });
    const res = await call('GET', '/admin/api/auth/admin/applications');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'SESSION_EXPIRED' });
    expect(H.fake.calls.filter((c) => c.path.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(await H.store.get(sid, H.h.clock)).toBeNull();
  });

  it('failed refresh destroys the session, clears the cookie and returns 401 SESSION_EXPIRED', async () => {
    const { call, sid } = await setup({ role: 'ADMIN', mfa: true, expireLoginTokens: true, refreshFails: true });
    const res = await call('GET', '/admin/api/auth/admin/applications');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ code: 'SESSION_EXPIRED' });
    expect(String(res.headers['set-cookie'])).toMatch(/admin_session=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/);
    expect(await H.store.get(sid, H.h.clock)).toBeNull();
  });

  it('412 from auth is passed through with code PRECONDITION_FAILED', async () => {
    const { call } = await setup();
    const res = await call('PATCH', '/admin/api/auth/admin/products/p1', { payload: { name: 'n' }, headers: { 'if-match': 'stale' } });
    expect(res.statusCode).toBe(412);
    expect(res.json()).toEqual({ message: 'stale', code: 'PRECONDITION_FAILED' });
  });

  it('concurrent 401s share a single refresh', async () => {
    const { call } = await setup({ role: 'ADMIN', mfa: true, expireLoginTokens: true });
    const rs = await Promise.all([call('GET', '/admin/api/auth/users'), call('GET', '/admin/api/auth/admin/products')]);
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(H.fake.calls.filter((c) => c.path.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('a request holding an already-rotated token reuses the stored tokens instead of refreshing again', async () => {
    const { call, sid } = await setup({ role: 'ADMIN', mfa: true, expireLoginTokens: true });
    const old = (await H.store.get(sid, H.h.clock))!;
    expect((await call('GET', '/admin/api/auth/users')).statusCode).toBe(200);
    // B was authenticated before A's refresh finished: its snapshot has the old tokens.
    const realGet = H.store.get.bind(H.store);
    let first = true;
    H.store.get = async (id, now) => {
      if (first) {
        first = false;
        return old;
      }
      return realGet(id, now);
    };
    const b = await call('GET', '/admin/api/auth/admin/products');
    expect(b.statusCode).toBe(200);
    expect(H.fake.calls.filter((c) => c.path.endsWith('/auth/refresh'))).toHaveLength(1);
  });
});
