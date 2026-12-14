import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { AuthClient } from '../src/auth-client.js';
import { loadConfig } from '../src/config.js';
import { MemorySessionStore } from '../src/session/memory-store.js';
import { PASSWORD, startFakeAuth, type FakeAuthOptions } from './fake-auth.js';

export async function makeHarness(opts: FakeAuthOptions, logLevel = 'info') {
  const fake = await startFakeAuth(opts);
  const config = loadConfig({ AUTH_API_URL: fake.url, SESSION_KEY: 'ab'.repeat(32), DATABASE_URL: 'postgres://x' });
  const store = new MemorySessionStore();
  const h = { clock: new Date(), logs: [] as string[] };
  const stream = new Writable({
    write(chunk, _enc, cb) {
      h.logs.push(String(chunk));
      cb();
    },
  });
  const app: FastifyInstance = buildApp({
    config,
    store,
    auth: new AuthClient(fake.url),
    now: () => h.clock,
    logger: { level: logLevel, stream },
  });
  await app.ready();
  const close = async () => {
    await app.close();
    await fake.close();
  };

  /** Logs in (with MFA) and returns an active session. */
  async function activeSession() {
    const l = await app.inject({
      method: 'POST',
      url: '/admin/api/session/login',
      payload: { email: 'admin@example.com', password: PASSWORD },
    });
    const mfa = l.cookies.find((c) => c.name === 'admin_mfa')!;
    const res = await app.inject({
      method: 'POST',
      url: '/admin/api/session/mfa',
      payload: { code: '123456', method: 'TOTP' },
      cookies: { admin_mfa: mfa.value },
    });
    return { sid: res.cookies.find((c) => c.name === 'admin_session')!.value, csrf: res.json().csrfToken as string };
  }

  /** Logs in an ADMIN without MFA: restricted enrollment session. */
  async function enrollmentSession() {
    const l = await app.inject({
      method: 'POST',
      url: '/admin/api/session/login',
      payload: { email: 'admin@example.com', password: PASSWORD },
    });
    return { sid: l.cookies.find((c) => c.name === 'admin_session')!.value, csrf: l.json().csrfToken as string };
  }

  return { fake, app, store, h, close, activeSession, enrollmentSession };
}
