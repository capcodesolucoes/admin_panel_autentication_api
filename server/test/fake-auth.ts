import Fastify from 'fastify';
import { UnsecuredJWT } from 'jose';
import type { AddressInfo } from 'node:net';

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

export interface FakeAuthOptions {
  role?: 'ADMIN' | 'USER';
  /** login answers mfa_required (and verify returns a token with amr mfa) */
  mfa?: boolean;
  /** amr of the token returned by mfa/verify */
  verifyAmr?: string[];
  /** role of the token returned by mfa/verify (defaults to `role`) */
  verifyRole?: 'ADMIN' | 'USER';
  /** login with this email answers 423 / 429 */
  lockedEmail?: string;
}

const P = '/authentication_api/api/v1';

function jwt(role: string, amr: string[]): string {
  return new UnsecuredJWT({ email: 'admin@example.com', role, amr })
    .setSubject('user-1')
    .setExpirationTime('15m')
    .encode();
}

export async function startFakeAuth(opts: FakeAuthOptions = {}) {
  const role = opts.role ?? 'ADMIN';
  const calls: Call[] = [];
  const app = Fastify();
  app.addHook('preHandler', async (req) => {
    calls.push({
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
      body: req.body,
    });
  });
  const user = { id: 'user-1', name: 'Admin', email: 'admin@example.com', role, emailVerified: true };
  const authenticated = (r: string, amr: string[]) => ({
    type: 'authenticated',
    accessToken: jwt(r, amr),
    refreshToken: 'refresh-1',
    user: { ...user, role: r },
  });

  app.post(`${P}/auth/login`, async (req, reply) => {
    const b = req.body as { email: string; password: string };
    if (opts.lockedEmail && b.email === opts.lockedEmail) return reply.code(423).send({ message: 'locked' });
    if (b.password === 'rate') return reply.code(429).header('retry-after', '30').send({ message: 'slow down' });
    if (b.password !== 'secret') return reply.code(401).send({ message: 'invalid' });
    if (opts.mfa) return { type: 'mfa_required', mfaToken: 'mfa-token-1', availableMethods: ['TOTP', 'RECOVERY'] };
    return authenticated(role, []);
  });
  app.post(`${P}/auth/mfa/verify`, async (req, reply) => {
    const b = req.body as { mfaToken: string; code: string };
    if (b.mfaToken !== 'mfa-token-1' || b.code !== '123456') return reply.code(401).send({ message: 'bad code' });
    return authenticated(opts.verifyRole ?? role, opts.verifyAmr ?? ['pwd', 'mfa']);
  });
  app.post(`${P}/auth/refresh`, async () => ({ accessToken: jwt(role, ['pwd', 'mfa']), refreshToken: 'refresh-2' }));
  app.post(`${P}/auth/logout`, async (_req, reply) => reply.code(204).send());
  app.post(`${P}/auth/mfa/setup`, async () => ({ method: 'TOTP', qrCodeUrl: 'otpauth://totp/x?secret=ABC' }));
  app.post(`${P}/auth/mfa/verify-setup`, async (req, reply) => {
    const b = req.body as { code: string };
    if (b.code !== '123456') return reply.code(400).send({ message: 'bad code' });
    return { recoveryCodes: Array.from({ length: 10 }, (_, i) => `rc-${i}`) };
  });

  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, calls, close: () => app.close() };
}
