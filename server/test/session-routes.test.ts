import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { AuthClient } from '../src/auth-client.js';
import { loadConfig } from '../src/config.js';
import { MemorySessionStore } from '../src/session/memory-store.js';
import { PASSWORD, startFakeAuth, type FakeAuthOptions } from './fake-auth.js';

type Fake = Awaited<ReturnType<typeof startFakeAuth>>;

let fake: Fake;
let app: FastifyInstance;
let store: MemorySessionStore;
let clock: Date;
let logs: string[];

async function setup(opts: FakeAuthOptions) {
  fake = await startFakeAuth(opts);
  const config = loadConfig({
    AUTH_API_URL: fake.url,
    SESSION_KEY: 'ab'.repeat(32),
    DATABASE_URL: 'postgres://x',
  });
  store = new MemorySessionStore();
  clock = new Date();
  logs = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  app = buildApp({
    config,
    store,
    auth: new AuthClient(fake.url),
    now: () => clock,
    logger: { level: 'info', stream },
  });
  await app.ready();
}

afterEach(async () => {
  await app?.close();
  await fake?.close();
});

function cookieOf(res: { cookies: Array<{ name: string; value: string }> }, name: string) {
  return res.cookies.find((c) => c.name === name);
}
function setCookieHeader(res: { headers: Record<string, unknown> }, name: string) {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return arr.find((c) => String(c).startsWith(`${name}=`)) as string | undefined;
}

async function login(password = PASSWORD) {
  return app.inject({
    method: 'POST',
    url: '/admin/api/session/login',
    payload: { email: 'admin@example.com', password },
    headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'TestBrowser/1.0' },
  });
}

async function fullLogin() {
  const l = await login();
  const mfaCookie = cookieOf(l, 'admin_mfa')!;
  const res = await app.inject({
    method: 'POST',
    url: '/admin/api/session/mfa',
    payload: { code: '123456', method: 'TOTP' },
    cookies: { admin_mfa: mfaCookie.value },
  });
  return { res, session: cookieOf(res, 'admin_session')!, csrf: res.json().csrfToken as string };
}

describe('session routes', () => {
  describe('USER', () => {
    beforeEach(() => setup({ role: 'USER' }));
    it('login of USER returns 403 NOT_ADMIN and sets no session cookie', async () => {
      const res = await login();
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ code: 'NOT_ADMIN' });
      expect(cookieOf(res, 'admin_session')).toBeUndefined();
    });
  });

  describe('ADMIN with MFA', () => {
    beforeEach(() => setup({ role: 'ADMIN', mfa: true }));

    it('login of ADMIN with MFA returns mfa_required and no session', async () => {
      const res = await login();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ state: 'mfa_required', methods: ['TOTP', 'RECOVERY'] });
      expect(cookieOf(res, 'admin_session')).toBeUndefined();
      const h = setCookieHeader(res, 'admin_mfa')!;
      expect(h).toMatch(/HttpOnly/i);
      expect(h).toMatch(/Max-Age=300/i);
      expect(h).not.toContain('mfa-token-1');
    });

    it('login maps wrong password (401) and an upstream VALIDATION_ERROR (400) to 401 INVALID_CREDENTIALS', async () => {
      const wrong = await login('wrong-password');
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json()).toEqual({ code: 'INVALID_CREDENTIALS' });
      // 'nope' fails LoginBodySchema (minLength 8): auth answers 400 VALIDATION_ERROR; no details leak.
      const short = await login('nope');
      expect(short.statusCode).toBe(401);
      expect(short.json()).toEqual({ code: 'INVALID_CREDENTIALS' });
    });

    it('login passes through the rate limit as 429 RATE_LIMITED with Retry-After', async () => {
      const res = await login('rate-limited');
      expect(res.statusCode).toBe(429);
      expect(res.json()).toEqual({ code: 'RATE_LIMITED' });
      expect(res.headers['retry-after']).toBe('30');
    });

    it('mfa verify sets admin_session cookie with HttpOnly Secure SameSite=Strict Path=/admin', async () => {
      const { res } = await fullLogin();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ state: 'active', email: 'admin@example.com' });
      const h = setCookieHeader(res, 'admin_session')!;
      expect(h).toMatch(/HttpOnly/i);
      expect(h).toMatch(/Secure/i);
      expect(h).toMatch(/SameSite=Strict/i);
      expect(h).toMatch(/Path=\/admin/);
      const cleared = setCookieHeader(res, 'admin_mfa')!;
      expect(cleared).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
    });

    it('mfa without or with a tampered admin_mfa cookie is rejected', async () => {
      const none = await app.inject({ method: 'POST', url: '/admin/api/session/mfa', payload: { code: '123456', method: 'TOTP' } });
      expect(none.statusCode).toBe(401);
      const bad = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa',
        payload: { code: '123456', method: 'TOTP' },
        cookies: { admin_mfa: 'garbage' },
      });
      expect(bad.statusCode).toBe(401);
    });

    it('mfa with an expired admin_mfa cookie is rejected', async () => {
      const l = await login();
      const mfa = cookieOf(l, 'admin_mfa')!.value;
      clock = new Date(clock.getTime() + 6 * 60_000);
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa',
        payload: { code: '123456', method: 'TOTP' },
        cookies: { admin_mfa: mfa },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'MFA_EXPIRED' });
    });

    it('GET session after 31 min idle returns 401 SESSION_EXPIRED', async () => {
      const { session } = await fullLogin();
      const ok = await app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: session.value } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ state: 'active', email: 'admin@example.com' });
      clock = new Date(clock.getTime() + 31 * 60_000);
      const res = await app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: session.value } });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'SESSION_EXPIRED' });
    });

    it('GET session without cookie returns 401 SESSION_EXPIRED', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/api/session' });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'SESSION_EXPIRED' });
    });

    it('forwards x-forwarded-for and x-original-user-agent to auth login', async () => {
      await login();
      const call = fake.calls.find((c) => c.path.endsWith('/auth/login'))!;
      expect(call.headers['x-forwarded-for']).toBe('203.0.113.7');
      expect(call.headers['x-original-user-agent']).toBe('TestBrowser/1.0');
    });

    it('DELETE session calls auth logout and clears cookie', async () => {
      const { session, csrf } = await fullLogin();
      const res = await app.inject({
        method: 'DELETE',
        url: '/admin/api/session',
        cookies: { admin_session: session.value },
        headers: { 'x-csrf-token': csrf },
      });
      expect(res.statusCode).toBe(204);
      const call = fake.calls.find((c) => c.path.endsWith('/auth/logout'))!;
      expect(String(call.headers.authorization)).toMatch(/^Bearer /);
      expect(call.body).toEqual({ refreshToken: 'refresh-1' });
      // auth really revoked the session (LogoutBodySchema requires a JSON object body).
      expect(fake.logouts).toHaveLength(1);
      expect(setCookieHeader(res, 'admin_session')).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
      const after = await app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: session.value } });
      expect(after.statusCode).toBe(401);
    });

    it('mutation without X-CSRF-Token returns 403 CSRF', async () => {
      const { session } = await fullLogin();
      const res = await app.inject({ method: 'DELETE', url: '/admin/api/session', cookies: { admin_session: session.value } });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ code: 'CSRF' });
      const wrong = await app.inject({
        method: 'DELETE',
        url: '/admin/api/session',
        cookies: { admin_session: session.value },
        headers: { 'x-csrf-token': 'nope' },
      });
      expect(wrong.statusCode).toBe(403);
    });

    it('does not log cookies, tokens, passwords or codes', async () => {
      const { session } = await fullLogin();
      await app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: session.value } });
      const all = logs.join('');
      expect(all.length).toBeGreaterThan(0);
      for (const secret of [session.value, 'secret', '123456', 'mfa-token-1', 'refresh-1']) {
        expect(all).not.toContain(secret);
      }
    });

    it('active session reaches the /admin/api/auth proxy (unlisted route: 404 NOT_ALLOWED)', async () => {
      const { session } = await fullLogin();
      const res = await app.inject({ method: 'GET', url: '/admin/api/auth/anything', cookies: { admin_session: session.value } });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ code: 'NOT_ALLOWED' });
    });

    it('unauthenticated /admin/api/auth/* returns 401 SESSION_EXPIRED', async () => {
      const res = await app.inject({ method: 'GET', url: '/admin/api/auth/anything' });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'SESSION_EXPIRED' });
    });
  });

  describe('token lacking mfa', () => {
    beforeEach(() => setup({ role: 'ADMIN', mfa: true, verifyAmr: ['pwd'] }));
    it('mfa verify with token lacking amr mfa returns 403', async () => {
      const l = await login();
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa',
        payload: { code: '123456', method: 'TOTP' },
        cookies: { admin_mfa: cookieOf(l, 'admin_mfa')!.value },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ code: 'NOT_ADMIN' });
      expect(cookieOf(res, 'admin_session')).toBeUndefined();
    });
  });

  describe('ADMIN without MFA', () => {
    beforeEach(() => setup({ role: 'ADMIN', mfa: false }));

    async function enroll() {
      const l = await login();
      return { l, session: cookieOf(l, 'admin_session')!, csrf: l.json().csrfToken as string };
    }

    it('ADMIN without MFA gets mfa_enrollment and can only call mfa-setup', async () => {
      const { l, session, csrf } = await enroll();
      expect(l.statusCode).toBe(200);
      expect(l.json().state).toBe('mfa_enrollment');
      expect(typeof csrf).toBe('string');

      for (const method of ['GET', 'POST'] as const) {
        const res = await app.inject({
          method,
          url: '/admin/api/auth/admin/applications',
          cookies: { admin_session: session.value },
          headers: { 'x-csrf-token': csrf },
        });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ code: 'MFA_REQUIRED' });
      }

      const setup1 = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup',
        cookies: { admin_session: session.value },
        headers: { 'x-csrf-token': csrf },
      });
      expect(setup1.statusCode).toBe(200);
      expect(setup1.json()).toEqual({ qrCodeUrl: 'data:image/png;base64,QRCODE' });
    });

    it('mfa-setup/verify returns recovery codes and destroys the session', async () => {
      const { session, csrf } = await enroll();
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup/verify',
        payload: { code: '123456' },
        cookies: { admin_session: session.value },
        headers: { 'x-csrf-token': csrf },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().recoveryCodes).toHaveLength(10);
      const after = await app.inject({ method: 'GET', url: '/admin/api/session', cookies: { admin_session: session.value } });
      expect(after.statusCode).toBe(401);
    });

    it('mfa-setup is refused for an active session', async () => {
      // an active session cannot be built here without MFA; use the store directly
      const { id } = await store.create({
        userId: 'u', email: 'a@b', state: 'active', accessToken: 'x', refreshToken: 'y', csrfToken: 'c',
      });
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup',
        cookies: { admin_session: id },
        headers: { 'x-csrf-token': 'c' },
      });
      expect(res.statusCode).toBe(403);
    });
  });

  describe('review fixes', () => {
    it('(a) does not touch the session when MFA_REQUIRED or CSRF checks fail', async () => {
      await setup({ role: 'ADMIN', mfa: false });
      const l = await login();
      const sid = cookieOf(l, 'admin_session')!.value;
      const csrf = l.json().csrfToken as string;
      const t0 = (await store.get(sid, clock))!.lastSeenAt;
      clock = new Date(clock.getTime() + 10 * 60_000);
      const mfaReq = await app.inject({
        method: 'GET',
        url: '/admin/api/auth/admin/applications',
        cookies: { admin_session: sid },
      });
      expect(mfaReq.json()).toEqual({ code: 'MFA_REQUIRED' });
      const badCsrf = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup',
        cookies: { admin_session: sid },
        headers: { 'x-csrf-token': 'wrong' },
      });
      expect(badCsrf.json()).toEqual({ code: 'CSRF' });
      expect((await store.get(sid, clock))!.lastSeenAt).toEqual(t0);
      const ok = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup',
        cookies: { admin_session: sid },
        headers: { 'x-csrf-token': csrf },
      });
      expect(ok.statusCode).toBe(200);
      expect((await store.get(sid, clock))!.lastSeenAt).toEqual(clock);
    });

    it('(b) malformed JWT on login returns 502 UPSTREAM_ERROR, logs the upstream session out, no cookie', async () => {
      await setup({ role: 'ADMIN', mfa: false, malformedJwt: true });
      const res = await login();
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ code: 'UPSTREAM_ERROR' });
      expect(cookieOf(res, 'admin_session')).toBeUndefined();
      expect(fake.calls.some((c) => c.path.endsWith('/auth/logout'))).toBe(true);
    });

    it('(b) malformed JWT on mfa verify returns 502 UPSTREAM_ERROR and logs out', async () => {
      await setup({ role: 'ADMIN', mfa: true, malformedJwt: true });
      const l = await login();
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa',
        payload: { code: '123456', method: 'TOTP' },
        cookies: { admin_mfa: cookieOf(l, 'admin_mfa')!.value },
      });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ code: 'UPSTREAM_ERROR' });
      expect(cookieOf(res, 'admin_session')).toBeUndefined();
      expect(fake.calls.some((c) => c.path.endsWith('/auth/logout'))).toBe(true);
    });

    it('(c) mfa-setup refreshes on 401 and retries', async () => {
      await setup({ role: 'ADMIN', mfa: false, expireLoginTokens: true });
      const l = await login();
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup',
        cookies: { admin_session: cookieOf(l, 'admin_session')!.value },
        headers: { 'x-csrf-token': l.json().csrfToken },
      });
      expect(res.statusCode).toBe(200);
      expect(fake.calls.filter((c) => c.path.endsWith('/auth/refresh'))).toHaveLength(1);
    });

    it('(c) mfa-setup/verify refreshes on 401 and retries', async () => {
      await setup({ role: 'ADMIN', mfa: false, expireLoginTokens: true });
      const l = await login();
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup/verify',
        payload: { code: '123456' },
        cookies: { admin_session: cookieOf(l, 'admin_session')!.value },
        headers: { 'x-csrf-token': l.json().csrfToken },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().recoveryCodes).toHaveLength(10);
    });

    it('(c) mfa-setup/verify that still ends in 401 returns 401 SESSION_EXPIRED, never INVALID_CODE', async () => {
      await setup({ role: 'ADMIN', mfa: false, alwaysUnauthorized: true });
      const l = await login();
      const sid = cookieOf(l, 'admin_session')!.value;
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa-setup/verify',
        payload: { code: '123456' },
        cookies: { admin_session: sid },
        headers: { 'x-csrf-token': l.json().csrfToken },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'SESSION_EXPIRED' });
      expect(await store.get(sid, clock)).toBeNull();
    });

    it.each(['000000', '12345'])(
      '(c) a wrong enrollment code %s (auth 401 MFA_CODE_INVALID / 400 VALIDATION_ERROR) is 400 INVALID_CODE and keeps the session',
      async (code) => {
        await setup({ role: 'ADMIN', mfa: false });
        const l = await login();
        const sid = cookieOf(l, 'admin_session')!.value;
        const res = await app.inject({
          method: 'POST',
          url: '/admin/api/session/mfa-setup/verify',
          payload: { code },
          cookies: { admin_session: sid },
          headers: { 'x-csrf-token': l.json().csrfToken },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ code: 'INVALID_CODE' });
        expect(fake.calls.filter((c) => c.path.endsWith('/auth/refresh'))).toHaveLength(0);
        expect(await store.get(sid, clock)).not.toBeNull();
        expect(setCookieHeader(res, 'admin_session')).toBeUndefined();
      },
    );
  });

  describe('login errors from auth', () => {
    it.each([
      ['unverifiedEmail', 403, 'EMAIL_NOT_VERIFIED'],
      ['inactiveEmail', 403, 'USER_INACTIVE'],
      ['lockedEmail', 429, 'ACCOUNT_LOCKED'],
    ] as const)('%s: auth answer becomes %i %s', async (opt, status, code) => {
      await setup({ role: 'ADMIN', mfa: true, [opt]: 'admin@example.com' });
      const res = await login();
      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({ code });
      expect(cookieOf(res, 'admin_session')).toBeUndefined();
    });
  });

  describe('login MFA errors from auth', () => {
    it('a wrong code (401 MFA_CODE_INVALID) is 401 INVALID_CODE and keeps the MFA cookie', async () => {
      await setup({ role: 'ADMIN', mfa: true });
      const l = await login();
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa',
        payload: { code: '000000', method: 'TOTP' },
        cookies: { admin_mfa: cookieOf(l, 'admin_mfa')!.value },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'INVALID_CODE' });
      expect(setCookieHeader(res, 'admin_mfa')).toBeUndefined();
    });

    it('an expired challenge (401 MFA_TOKEN_EXPIRED) is 401 MFA_EXPIRED and clears the MFA cookie', async () => {
      await setup({ role: 'ADMIN', mfa: true, mfaTokenExpired: true });
      const l = await login();
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa',
        payload: { code: '123456', method: 'TOTP' },
        cookies: { admin_mfa: cookieOf(l, 'admin_mfa')!.value },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'MFA_EXPIRED' });
      expect(setCookieHeader(res, 'admin_mfa')).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
    });
  });

  describe('upstream logout', () => {
    it('NOT_ADMIN login revokes the upstream session', async () => {
      await setup({ role: 'USER' });
      const res = await login();
      expect(res.statusCode).toBe(403);
      expect(fake.logouts).toHaveLength(1);
    });

    it('DELETE session with an expired access token refreshes once and then revokes', async () => {
      await setup({ role: 'ADMIN', mfa: true, expireLoginTokens: true });
      const { session, csrf } = await fullLogin();
      const res = await app.inject({
        method: 'DELETE',
        url: '/admin/api/session',
        cookies: { admin_session: session.value },
        headers: { 'x-csrf-token': csrf },
      });
      expect(res.statusCode).toBe(204);
      expect(fake.calls.filter((c) => c.path.endsWith('/auth/refresh'))).toHaveLength(1);
      expect(fake.logouts).toHaveLength(1);
      expect(fake.calls.filter((c) => c.path.endsWith('/auth/logout')).at(-1)!.body).toEqual({ refreshToken: 'refresh-2' });
    });
  });

  describe('MFA code by e-mail', () => {
    const emailCode = (mfa?: string, headers: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url: '/admin/api/session/mfa/email-code',
        ...(mfa ? { cookies: { admin_mfa: mfa } } : {}),
        headers,
      });

    it('sends the e-mail code with the sealed mfaToken; no session or CSRF needed', async () => {
      await setup({ role: 'ADMIN', mfa: true, mfaMethods: ['TOTP', 'EMAIL', 'RECOVERY'] });
      const l = await login();
      const res = await emailCode(cookieOf(l, 'admin_mfa')!.value, { 'x-forwarded-for': '203.0.113.7' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ sent: true });
      const call = fake.calls.find((c) => c.path.endsWith('/auth/mfa/email-code'))!;
      expect(call.method).toBe('POST');
      expect(call.body).toEqual({ mfaToken: 'mfa-token-1' });
      expect(call.headers.authorization).toBeUndefined();
      expect(call.headers['x-forwarded-for']).toBe('203.0.113.7');
      expect(cookieOf(res, 'admin_session')).toBeUndefined();
    });

    it('without a valid admin_mfa cookie it is 401 MFA_EXPIRED and auth is not called', async () => {
      await setup({ role: 'ADMIN', mfa: true, mfaMethods: ['TOTP', 'EMAIL'] });
      for (const res of [await emailCode(), await emailCode('garbage')]) {
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ code: 'MFA_EXPIRED' });
      }
      expect(fake.calls.some((c) => c.path.endsWith('/auth/mfa/email-code'))).toBe(false);
    });

    it.each([
      [{ mfaTokenExpired: true }, 401, 'MFA_EXPIRED'],
      [{ emailCodeRateLimited: true }, 429, 'RATE_LIMITED'],
      [{ mfaMethods: ['TOTP'] }, 400, 'METHOD_NOT_ALLOWED'],
    ] as const)('auth errors %j become %i %s', async (extra, status, code) => {
      await setup({ role: 'ADMIN', mfa: true, mfaMethods: ['TOTP', 'EMAIL'], ...extra });
      const l = await login();
      const res = await emailCode(cookieOf(l, 'admin_mfa')!.value);
      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({ code });
    });
  });
});
