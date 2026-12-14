import { afterEach, describe, expect, it } from 'vitest';
import { makeHarness } from './helpers.js';
import type { FakeAuthOptions } from './fake-auth.js';

let H: Awaited<ReturnType<typeof makeHarness>>;
afterEach(() => H?.close());

async function setup(opts: FakeAuthOptions = {}, logLevel = 'info') {
  H = await makeHarness({ role: 'ADMIN', mfa: true, ...opts }, logLevel);
  const { sid, csrf } = await H.activeSession();
  const call = (method: string, url: string, payload?: unknown) =>
    H.app.inject({
      method: method as 'GET',
      url,
      payload: payload as object | undefined,
      cookies: { admin_session: sid },
      headers: { 'x-csrf-token': csrf },
    });
  const upstream = () => H.fake.calls.filter((c) => c.path.includes('/authentication_api/api/v1/') && !c.path.includes('/auth/'));
  return { call, upstream };
}

const patchCalls = (u: { method: string }[]) => u.filter((c) => c.method === 'PATCH');

describe('admin rules', () => {
  it('demoting yourself returns 409 SELF_DEMOTION and auth PATCH is not called', async () => {
    const { call, upstream } = await setup({ admins: ['user-1', 'u2'] });
    const res = await call('PATCH', '/admin/api/auth/users/user-1', { role: 'USER' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'SELF_DEMOTION' });
    expect(upstream()).toHaveLength(0);
  });

  it('demoting the last admin returns 409 LAST_ADMIN', async () => {
    const { call, upstream } = await setup({ admins: ['u2'] });
    const res = await call('PATCH', '/admin/api/auth/users/u2', { role: 'USER' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'LAST_ADMIN' });
    expect(patchCalls(upstream())).toHaveLength(0);
  });

  it('demoting another admin when there are two is forwarded', async () => {
    const { call, upstream } = await setup({ admins: ['user-1', 'u2'] });
    const res = await call('PATCH', '/admin/api/auth/users/u2', { role: 'USER' });
    expect(res.statusCode).toBe(200);
    expect(patchCalls(upstream())).toHaveLength(1);
  });

  it('setting USER on a non-admin is forwarded even with a single admin', async () => {
    const { call, upstream } = await setup({ admins: ['user-1'] });
    const res = await call('PATCH', '/admin/api/auth/users/u9', { role: 'USER' });
    expect(res.statusCode).toBe(200);
    expect(patchCalls(upstream())).toHaveLength(1);
  });

  it('admin list failure returns 502 UPSTREAM_ERROR and does not PATCH', async () => {
    const { call, upstream } = await setup({ admins: ['u2'], adminListStatus: 500 });
    const res = await call('PATCH', '/admin/api/auth/users/u2', { role: 'USER' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ code: 'UPSTREAM_ERROR' });
    expect(patchCalls(upstream())).toHaveLength(0);
  });

  it('promoting to ADMIN is forwarded without checks', async () => {
    const { call, upstream } = await setup({ admins: ['user-1'] });
    const res = await call('PATCH', '/admin/api/auth/users/u9', { role: 'ADMIN' });
    expect(res.statusCode).toBe(200);
    expect(upstream().map((c) => c.method)).toEqual(['PATCH']);
  });

  it('client secret in POST /client-apps response is returned once and never appears in logs', async () => {
    const { call } = await setup({}, 'trace');
    const created = await call('POST', '/admin/api/auth/client-apps', { name: 'App' });
    expect(created.statusCode).toBe(201);
    expect(created.json().clientSecret).toBe('s3cr3t-XYZ');
    const list = await call('GET', '/admin/api/auth/client-apps');
    expect(list.statusCode).toBe(200);
    expect(JSON.stringify(list.json())).not.toContain('s3cr3t');
    const listed = H.fake.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/client-apps'));
    expect(listed).toHaveLength(1);

    const logs = H.h.logs.join('');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain('s3cr3t-XYZ');
    const post = H.fake.calls.find((c) => c.method === 'POST' && c.path.endsWith('/client-apps'))!;
    const access = String(post.headers.authorization).replace('Bearer ', '');
    expect(access.length).toBeGreaterThan(10);
    expect(logs).not.toContain(access);
    expect(logs).not.toContain('refresh-1');
  });
});
