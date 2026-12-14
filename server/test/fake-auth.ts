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
  /** tokens issued by login/mfa verify are rejected (401) on protected routes; refreshed ones work */
  expireLoginTokens?: boolean;
  /** protected routes always answer 401, even with a refreshed token */
  alwaysUnauthorized?: boolean;
  /** POST /auth/refresh answers 401 */
  refreshFails?: boolean;
  /** login/mfa verify return an access token that is not a JWT */
  malformedJwt?: boolean;
  /** ids returned by GET /users?role=ADMIN (total = length unless adminTotal is set) */
  admins?: string[];
  adminTotal?: number;
  /** GET /users?role=ADMIN answers this status instead of the list */
  adminListStatus?: number;
}

const P = '/authentication_api/api/v1';

let seq = 0;
function jwt(role: string, amr: string[]): string {
  return new UnsecuredJWT({ email: 'admin@example.com', role, amr, n: ++seq })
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
  const refreshed = new Set<string>();
  /** true when the request must be answered 401 */
  const unauthorized = (req: { headers: Record<string, unknown> }) => {
    if (opts.alwaysUnauthorized) return true;
    if (!opts.expireLoginTokens) return false;
    const tok = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    return !refreshed.has(tok);
  };
  const authenticated = (r: string, amr: string[]) => ({
    type: 'authenticated',
    accessToken: opts.malformedJwt ? 'not-a-jwt' : jwt(r, amr),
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
  app.post(`${P}/auth/refresh`, async (_req, reply) => {
    if (opts.refreshFails) return reply.code(401).send({ message: 'invalid refresh' });
    const accessToken = jwt(role, ['pwd', 'mfa']);
    refreshed.add(accessToken);
    return { accessToken, refreshToken: 'refresh-2' };
  });
  app.post(`${P}/auth/logout`, async (_req, reply) => reply.code(204).send());
  app.post(`${P}/auth/mfa/setup`, async (req, reply) => {
    if (unauthorized(req)) return reply.code(401).send({ message: 'expired' });
    return { method: 'TOTP', qrCodeUrl: 'otpauth://totp/x?secret=ABC' };
  });
  app.post(`${P}/auth/mfa/verify-setup`, async (req, reply) => {
    if (unauthorized(req)) return reply.code(401).send({ message: 'expired' });
    const b = req.body as { code: string };
    if (b.code !== '123456') return reply.code(400).send({ message: 'bad code' });
    return { recoveryCodes: Array.from({ length: 10 }, (_, i) => `rc-${i}`) };
  });

  app.get(`${P}/users`, async (req, reply) => {
    if (unauthorized(req)) return reply.code(401).send({ message: 'expired' });
    const q = req.query as { role?: string };
    if (q.role !== 'ADMIN' || !opts.admins) return reply.header('etag', 'W/"v1"').send({ ok: true, path: req.url });
    if (opts.adminListStatus) return reply.code(opts.adminListStatus).send({ message: 'boom' });
    const data = opts.admins.map((id) => ({ id, name: id, email: `${id}@example.com`, role: 'ADMIN', status: 'ACTIVE', createdAt: '2026-01-01' }));
    return { data, total: opts.adminTotal ?? data.length, page: 1, limit: 100 };
  });
  app.post(`${P}/client-apps`, async (req, reply) => {
    if (unauthorized(req)) return reply.code(401).send({ message: 'expired' });
    return reply.code(201).send({ id: 'c1', name: 'App', clientId: 'cid', clientSecret: 's3cr3t-XYZ' });
  });
  app.get(`${P}/client-apps`, async (req, reply) => {
    if (unauthorized(req)) return reply.code(401).send({ message: 'expired' });
    return { data: [{ id: 'c1', name: 'App', clientId: 'cid' }] };
  });

  // Generic protected routes (the allowlisted admin APIs).
  app.route({
    method: ['GET', 'POST', 'PATCH', 'DELETE'],
    url: `${P}/*`,
    handler: async (req, reply) => {
      if (unauthorized(req)) return reply.code(401).send({ message: 'expired' });
      if (req.headers['if-match'] === 'stale') return reply.code(412).send({ message: 'stale' });
      return reply.header('etag', 'W/"v1"').send({ ok: true, path: req.url });
    },
  });

  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, calls, close: () => app.close() };
}
