import { afterEach, describe, expect, it, vi } from 'vitest';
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
  return { call, upstream, sid };
}

// The browser PATCHes /admin/api/auth/users/:id; auth only has PUT /users/:id (user.routes.ts).
const putCalls = (u: { method: string }[]) => u.filter((c) => c.method === 'PUT');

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
    expect(putCalls(upstream())).toHaveLength(0);
  });

  it('demoting another admin when there are two is forwarded', async () => {
    const { call, upstream } = await setup({ admins: ['user-1', 'u2'] });
    const res = await call('PATCH', '/admin/api/auth/users/u2', { role: 'USER' });
    expect(res.statusCode).toBe(200);
    expect(putCalls(upstream())).toHaveLength(1);
  });

  it('setting USER on a non-admin is forwarded even with a single admin', async () => {
    const { call, upstream } = await setup({ admins: ['user-1'] });
    const res = await call('PATCH', '/admin/api/auth/users/u9', { role: 'USER' });
    expect(res.statusCode).toBe(200);
    expect(putCalls(upstream())).toHaveLength(1);
  });

  it('admin list failure returns 502 UPSTREAM_ERROR and does not PATCH', async () => {
    const { call, upstream } = await setup({ admins: ['u2'], adminListStatus: 500 });
    const res = await call('PATCH', '/admin/api/auth/users/u2', { role: 'USER' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ code: 'UPSTREAM_ERROR' });
    expect(putCalls(upstream())).toHaveLength(0);
  });

  it('promoting to ADMIN is forwarded without checks', async () => {
    const { call, upstream } = await setup({ admins: ['user-1'] });
    const res = await call('PATCH', '/admin/api/auth/users/u9', { role: 'ADMIN' });
    expect(res.statusCode).toBe(200);
    expect(upstream().map((c) => c.method)).toEqual(['PUT']);
  });

  it('the LAST_ADMIN guard counts only ACTIVE admins', async () => {
    const { call, upstream } = await setup({ admins: ['u2', { id: 'u3', status: 'INACTIVE' }] });
    const res = await call('PATCH', '/admin/api/auth/users/u2', { role: 'USER' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ code: 'LAST_ADMIN' });
    expect(putCalls(upstream())).toHaveLength(0);
    const list = upstream().find((c) => c.method === 'GET')!;
    expect(new URL(list.path, 'http://x').searchParams.get('status')).toBe('ACTIVE');
    expect(new URL(list.path, 'http://x').searchParams.get('role')).toBe('ADMIN');
  });

  it('demoting an INACTIVE admin is forwarded even with a single active admin', async () => {
    const { call, upstream } = await setup({ admins: ['user-1', { id: 'u3', status: 'INACTIVE' }] });
    const res = await call('PATCH', '/admin/api/auth/users/u3', { role: 'USER' });
    expect(res.statusCode).toBe(200);
    expect(putCalls(upstream())).toHaveLength(1);
  });

  it.each([[{}], [{ role: 'SUPER' }], [{ role: null }], [{ role: 'admin' }], [[]], [{ role: 'ADMIN', name: 'x' }]])(
    'role change body %j is rejected with 400 ROLE_ONLY and auth is not called',
    async (body) => {
      const { call, upstream } = await setup({ admins: ['user-1', 'u2'] });
      const res = await call('PATCH', '/admin/api/auth/users/u2', body);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ code: 'ROLE_ONLY' });
      expect(upstream()).toHaveLength(0);
    },
  );

  it('client secret in POST /client-apps response is returned once and never appears in any log sink', async () => {
    const { call, sid } = await setup({}, 'trace');
    const sinks: string[] = [];
    const grab = (...a: unknown[]) => {
      sinks.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
      return true;
    };
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation(grab);
    vi.spyOn(process.stdout, 'write').mockImplementation(grab as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(grab as never);
    H.h.logs.length = 0;

    let created, list;
    try {
      created = await call('POST', '/admin/api/auth/client-apps', { name: 'App' });
      list = await call('GET', '/admin/api/auth/client-apps');
    } finally {
      vi.restoreAllMocks();
    }

    // The browser gets the secret exactly once, on creation.
    expect(created.statusCode).toBe(201);
    expect(created.json().clientSecret).toBe('s3cr3t-XYZ');
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain('s3cr3t');

    const pino = H.h.logs.join('');
    // Proof that the capture works: requests were really logged.
    expect(pino.length).toBeGreaterThan(0);
    expect(pino).toContain('/admin/api/auth/client-apps');

    const post = H.fake.calls.find((c) => c.method === 'POST' && c.path.endsWith('/client-apps'))!;
    const access = String(post.headers.authorization).replace('Bearer ', '');
    expect(access.length).toBeGreaterThan(10);
    const all = [pino, ...sinks].join('\n');
    for (const secret of ['s3cr3t-XYZ', access, 'refresh-1', sid, 'Bearer ']) {
      expect(all).not.toContain(secret);
    }
  });
});
