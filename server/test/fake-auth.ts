import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { UnsecuredJWT } from 'jose';
import type { AddressInfo } from 'node:net';

/**
 * In-process stand-in for authentication_api. It mirrors the real contract (origin/master) for every
 * route the BFF calls: only the real methods are registered, bodies are validated with the same
 * schemas, and errors use the real `{ statusCode, error, code, message }` shape and codes:
 * - routes/auth.routes.ts (login, refresh, logout: body LogoutBodySchema, no auth preHandler)
 * - routes/mfa.routes.ts + schemas/mfa.schema.ts (verify, setup, verify-setup, email-code)
 * - routes/user.routes.ts + schemas/user.schema.ts (GET /users, PUT /users/:id; there is no PATCH)
 * - middlewares/auth.middleware.ts (MISSING_TOKEN / TOKEN_REVOKED / INVALID_TOKEN)
 * - app.ts error handler (VALIDATION_ERROR 400, domain codes -> status)
 */

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
}

export interface FakeAdmin {
  id: string;
  status?: 'ACTIVE' | 'INACTIVE';
}

export interface FakeAuthOptions {
  role?: 'ADMIN' | 'USER';
  /** login answers mfa_required (and verify returns a token with amr mfa) */
  mfa?: boolean;
  /** availableMethods of the MFA challenge (default TOTP + RECOVERY) */
  mfaMethods?: string[];
  /** amr of the token returned by mfa/verify */
  verifyAmr?: string[];
  /** role of the token returned by mfa/verify (defaults to `role`) */
  verifyRole?: 'ADMIN' | 'USER';
  /** login with this email answers 429 ACCOUNT_LOCKED (auth maps AccountLockedError to 429) */
  lockedEmail?: string;
  /** login with this email answers 403 EMAIL_NOT_VERIFIED */
  unverifiedEmail?: string;
  /** login with this email answers 403 USER_INACTIVE */
  inactiveEmail?: string;
  /** the MFA challenge has expired: mfa/verify and mfa/email-code answer 401 MFA_TOKEN_EXPIRED */
  mfaTokenExpired?: boolean;
  /** mfa/email-code answers 429 MFA_RATE_LIMITED */
  emailCodeRateLimited?: boolean;
  /** tokens issued by login/mfa verify are rejected (401 INVALID_TOKEN); refreshed ones work */
  expireLoginTokens?: boolean;
  /** protected routes always answer 401 INVALID_TOKEN, even with a refreshed token */
  alwaysUnauthorized?: boolean;
  /** POST /auth/refresh answers 401 INVALID_TOKEN */
  refreshFails?: boolean;
  /** login/mfa verify return an access token that is not a JWT */
  malformedJwt?: boolean;
  /** users with role ADMIN known to GET /users (strings are ACTIVE) */
  admins?: Array<string | FakeAdmin>;
  /** GET /users?role=ADMIN answers this status instead of the list */
  adminListStatus?: number;
}

/** The only password the fake accepts (LoginBodySchema requires 8..1024 chars). */
export const PASSWORD = 'secret-password';

const P = '/authentication_api/api/v1';

const STATUS_NAMES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  412: 'Precondition Failed',
  429: 'Too Many Requests',
};

function fail(reply: FastifyReply, statusCode: number, code: string, message = code) {
  return reply.code(statusCode).send({ statusCode, error: STATUS_NAMES[statusCode] ?? 'Error', code, message });
}

let seq = 0;
function jwt(role: string, amr: string[]): string {
  return new UnsecuredJWT({ email: 'admin@example.com', role, amr, sid: 'sid-1', jti: `j${++seq}` })
    .setSubject('user-1')
    .setExpirationTime('15m')
    .encode();
}

const str = { type: 'string' } as const;

const S = {
  login: {
    body: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 8, maxLength: 1024 },
      },
    },
  },
  refresh: { body: { type: 'object', required: ['refreshToken'], properties: { refreshToken: str } } },
  logout: { body: { type: 'object', properties: { refreshToken: str } } },
  mfaVerify: {
    body: {
      type: 'object',
      required: ['mfaToken', 'code', 'method'],
      properties: {
        mfaToken: str,
        code: { type: 'string', minLength: 1 },
        method: { type: 'string', enum: ['TOTP', 'EMAIL', 'RECOVERY'] },
      },
    },
  },
  mfaSetup: {
    body: { type: 'object', required: ['method'], properties: { method: { type: 'string', enum: ['TOTP', 'EMAIL'] } } },
  },
  mfaVerifySetup: {
    body: { type: 'object', required: ['code'], properties: { code: { type: 'string', minLength: 6, maxLength: 6 } } },
  },
  emailCode: { body: { type: 'object', properties: { mfaToken: str }, additionalProperties: false } },
  listUsers: {
    querystring: {
      type: 'object',
      properties: {
        page: { type: 'number', minimum: 1, default: 1 },
        limit: { type: 'number', minimum: 1, maximum: 100, default: 20 },
        role: { type: 'string', enum: ['USER', 'ADMIN'] },
        status: { type: 'string', enum: ['ACTIVE', 'INACTIVE'] },
        search: str,
      },
    },
  },
  updateUser: {
    body: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 100 },
        role: { type: 'string', enum: ['USER', 'ADMIN'] },
        phone: { type: ['string', 'null'] },
        birthDate: { type: ['string', 'null'] },
        bio: { type: ['string', 'null'] },
        locale: { type: ['string', 'null'] },
        timezone: { type: ['string', 'null'] },
        address: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
};

export async function startFakeAuth(opts: FakeAuthOptions = {}) {
  const role = opts.role ?? 'ADMIN';
  const methods = opts.mfaMethods ?? ['TOTP', 'RECOVERY'];
  const calls: Call[] = [];
  /** access tokens successfully revoked by POST /auth/logout */
  const logouts: string[] = [];
  const app = Fastify();

  // Same shape as auth src/app.ts: schema failures are 400 VALIDATION_ERROR.
  app.setErrorHandler((error: Error & { validation?: unknown; statusCode?: number }, _req, reply) => {
    if (error.validation) return fail(reply, 400, 'VALIDATION_ERROR', error.message);
    if (error.statusCode && error.statusCode < 500) return fail(reply, error.statusCode, 'VALIDATION_ERROR', error.message);
    return fail(reply, 500, 'INTERNAL_ERROR');
  });

  // onRequest also runs for unregistered routes/methods (404), so those calls are recorded too.
  app.addHook('onRequest', async (req) => {
    calls.push({ method: req.method, path: req.url, headers: { ...req.headers }, body: undefined });
  });
  app.addHook('preValidation', async (req) => {
    const c = calls.findLast((x) => x.path === req.url && x.method === req.method);
    if (c) c.body = req.body;
  });

  const user = { id: 'user-1', name: 'Admin', email: 'admin@example.com', role, emailVerified: true };
  const refreshed = new Set<string>();
  const revoked = new Set<string>();

  const bearer = (req: FastifyRequest) => {
    const h = req.headers.authorization;
    return typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : null;
  };
  /** Mirrors auth.middleware.ts; returns true when it already answered 401. */
  const rejectToken = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const tok = bearer(req);
    if (!tok) {
      fail(reply, 401, 'MISSING_TOKEN', 'Authorization header with Bearer token is required');
      return true;
    }
    if (revoked.has(tok)) {
      fail(reply, 401, 'TOKEN_REVOKED', 'Token has been revoked');
      return true;
    }
    if (opts.alwaysUnauthorized || (opts.expireLoginTokens && !refreshed.has(tok))) {
      fail(reply, 401, 'INVALID_TOKEN', 'Invalid or expired token');
      return true;
    }
    return false;
  };
  const authenticated = (r: string, amr: string[]) => ({
    type: 'authenticated',
    accessToken: opts.malformedJwt ? 'not-a-jwt' : jwt(r, amr),
    refreshToken: 'refresh-1',
    user: { ...user, role: r },
  });

  app.post(`${P}/auth/login`, { schema: S.login }, async (req, reply) => {
    const b = req.body as { email: string; password: string };
    if (b.password === 'rate-limited') {
      // @fastify/rate-limit answer (no domain code)
      return reply
        .code(429)
        .header('retry-after', '30')
        .send({ statusCode: 429, error: 'Too Many Requests', message: 'Rate limit exceeded' });
    }
    if (opts.lockedEmail && b.email === opts.lockedEmail) return fail(reply, 429, 'ACCOUNT_LOCKED', 'locked');
    if (b.password !== PASSWORD) return fail(reply, 401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    if (opts.inactiveEmail && b.email === opts.inactiveEmail) return fail(reply, 403, 'USER_INACTIVE', 'inactive');
    if (opts.unverifiedEmail && b.email === opts.unverifiedEmail) return fail(reply, 403, 'EMAIL_NOT_VERIFIED', 'unverified');
    if (opts.mfa) return { type: 'mfa_required', mfaToken: 'mfa-token-1', availableMethods: methods };
    return authenticated(role, ['pwd']);
  });

  /** Mirrors mfa-challenge.service; returns true when it already answered. */
  const rejectChallenge = (mfaToken: string | undefined, reply: FastifyReply): boolean => {
    if (opts.mfaTokenExpired) {
      fail(reply, 401, 'MFA_TOKEN_EXPIRED', 'MFA token has expired');
      return true;
    }
    if (mfaToken !== 'mfa-token-1') {
      fail(reply, 401, 'MFA_TOKEN_INVALID', 'Invalid or already used MFA token');
      return true;
    }
    return false;
  };

  app.post(`${P}/auth/mfa/verify`, { schema: S.mfaVerify }, async (req, reply) => {
    const b = req.body as { mfaToken: string; code: string; method: string };
    if (rejectChallenge(b.mfaToken, reply)) return reply;
    if (!methods.includes(b.method)) return fail(reply, 400, 'MFA_METHOD_NOT_ALLOWED');
    if (b.code !== '123456') return fail(reply, 401, 'MFA_CODE_INVALID', 'Invalid or expired MFA code');
    return authenticated(opts.verifyRole ?? role, opts.verifyAmr ?? ['pwd', 'mfa']);
  });

  app.post(`${P}/auth/mfa/email-code`, { schema: S.emailCode }, async (req, reply) => {
    if (req.headers.authorization && rejectToken(req, reply)) return reply;
    const b = req.body as { mfaToken?: string };
    if (!req.headers.authorization) {
      if (!b.mfaToken) return fail(reply, 401, 'MFA_TOKEN_INVALID');
      if (rejectChallenge(b.mfaToken, reply)) return reply;
      if (!methods.includes('EMAIL')) return fail(reply, 400, 'MFA_METHOD_NOT_ALLOWED');
    }
    if (opts.emailCodeRateLimited) return fail(reply, 429, 'MFA_RATE_LIMITED', 'Please wait');
    return { message: 'Verification code sent to your email.' };
  });

  app.post(`${P}/auth/refresh`, { schema: S.refresh }, async (_req, reply) => {
    if (opts.refreshFails) return fail(reply, 401, 'INVALID_TOKEN', 'Refresh token not found');
    const accessToken = jwt(role, ['pwd', 'mfa']);
    refreshed.add(accessToken);
    return { accessToken, refreshToken: 'refresh-2' };
  });

  // No auth preHandler: RevokeTokenUseCase verifies the token itself and throws INVALID_TOKEN.
  app.post(`${P}/auth/logout`, { schema: S.logout }, async (req, reply) => {
    const tok = bearer(req);
    const expired = opts.alwaysUnauthorized || (opts.expireLoginTokens && tok !== null && !refreshed.has(tok));
    if (!tok || tok === 'not-a-jwt' || expired || revoked.has(tok)) {
      return fail(reply, 401, 'INVALID_TOKEN', 'A valid access token is required for logout');
    }
    revoked.add(tok);
    logouts.push(tok);
    return reply.code(204).send();
  });

  app.post(`${P}/auth/mfa/setup`, { schema: S.mfaSetup }, async (req, reply) => {
    if (rejectToken(req, reply)) return reply;
    return {
      method: 'TOTP',
      qrCodeUrl: 'data:image/png;base64,QRCODE',
      secret: 'JBSWY3DPEHPK3PXP',
      message: 'Scan the QR code with your authenticator app, then verify with a code.',
    };
  });

  app.post(`${P}/auth/mfa/verify-setup`, { schema: S.mfaVerifySetup }, async (req, reply) => {
    if (rejectToken(req, reply)) return reply;
    const b = req.body as { code: string };
    if (b.code !== '123456') return fail(reply, 401, 'MFA_CODE_INVALID', 'Invalid or expired MFA code');
    return {
      recoveryCodes: Array.from({ length: 10 }, (_, i) => `AAAAAAAA-0000000${i}`),
      message: 'Two-factor authentication has been enabled. Save your recovery codes securely.',
    };
  });

  const admins: Required<FakeAdmin>[] = (opts.admins ?? []).map((a) =>
    typeof a === 'string' ? { id: a, status: 'ACTIVE' } : { id: a.id, status: a.status ?? 'ACTIVE' },
  );
  app.get(`${P}/users`, { schema: S.listUsers }, async (req, reply) => {
    if (rejectToken(req, reply)) return reply;
    const q = req.query as { role?: string; status?: string; page: number; limit: number };
    if (q.role === 'ADMIN' && opts.adminListStatus) return fail(reply, opts.adminListStatus, 'INTERNAL_ERROR');
    const all = admins.map((a) => ({
      id: a.id,
      name: a.id,
      email: `${a.id}@example.com`,
      role: 'ADMIN',
      status: a.status,
      createdAt: '2026-01-01T00:00:00.000Z',
    }));
    const data = all.filter((u) => (!q.role || u.role === q.role) && (!q.status || u.status === q.status));
    const page = data.slice((q.page - 1) * q.limit, q.page * q.limit);
    return reply
      .header('etag', 'W/"v1"')
      .send({ data: page, total: data.length, page: q.page, limit: q.limit, totalPages: Math.ceil(data.length / q.limit) });
  });

  app.put(`${P}/users/:id`, { schema: S.updateUser }, async (req, reply) => {
    if (rejectToken(req, reply)) return reply;
    const { id } = req.params as { id: string };
    const b = req.body as { role?: string };
    return { id, name: id, email: `${id}@example.com`, role: b.role ?? 'USER', status: 'ACTIVE', emailVerified: true };
  });

  app.post(`${P}/client-apps`, async (req, reply) => {
    if (rejectToken(req, reply)) return reply;
    return reply.code(201).send({ id: 'c1', name: 'App', clientId: 'cid', clientSecret: 's3cr3t-XYZ' });
  });
  app.get(`${P}/client-apps`, async (req, reply) => {
    if (rejectToken(req, reply)) return reply;
    return { data: [{ id: 'c1', name: 'App', clientId: 'cid' }] };
  });

  // The other allowlisted admin APIs, with their real methods only.
  const generic = async (req: FastifyRequest, reply: FastifyReply) => {
    if (rejectToken(req, reply)) return reply;
    if (req.headers['if-match'] === 'stale') return reply.code(412).send({ message: 'stale' });
    return reply.header('etag', 'W/"v1"').send({ ok: true, path: req.url });
  };
  for (const base of ['admin/applications', 'admin/products']) {
    app.get(`${P}/${base}`, generic);
    app.post(`${P}/${base}`, generic);
    app.get(`${P}/${base}/:id`, generic);
    app.patch(`${P}/${base}/:id`, generic);
    app.get(`${P}/${base}/:id/history`, generic);
  }
  app.post(`${P}/admin/applications/:id/email-preview`, generic);
  app.get(`${P}/client-apps/:id`, generic);
  app.patch(`${P}/client-apps/:id`, generic);
  app.get(`${P}/client-apps/:id/history`, generic);

  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, calls, logouts, close: () => app.close() };
}
