import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  COOKIE_BASE,
  MFA_COOKIE,
  SESSION_COOKIE,
  clearMfaCookie,
  clearSessionCookie,
  requestContext,
  requireSession,
} from '../app.js';
import type { AuthClient, AuthResponse } from '../auth-client.js';
import { readClaims } from '../claims.js';
import type { Config } from '../config.js';
import { newSessionId, openToken, sealToken } from '../crypto.js';
import type { SessionState, SessionStore } from '../session/store.js';
import { callWithRefresh, revokeUpstream } from '../upstream.js';

interface Deps {
  config: Config;
  store: SessionStore;
  auth: AuthClient;
  now: () => Date;
}

const MFA_MAX_AGE_S = 300;

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function upstreamCode(res: AuthResponse): string | undefined {
  const code = (res.body as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function send(reply: FastifyReply, res: AuthResponse, status: number, code: string) {
  const retry = res.headers['retry-after'];
  if (retry && status === 429) reply.header('retry-after', retry);
  return reply.code(status).send({ code });
}

/**
 * Login (POST /auth/login) failures. 400 VALIDATION_ERROR is reported as bad credentials so schema
 * details never reach the browser; ACCOUNT_LOCKED arrives as 429 (auth src/app.ts error map).
 */
function failLogin(reply: FastifyReply, res: AuthResponse) {
  const code = upstreamCode(res);
  if (res.status === 400 || res.status === 401) return send(reply, res, 401, 'INVALID_CREDENTIALS');
  if (res.status === 403 && (code === 'EMAIL_NOT_VERIFIED' || code === 'USER_INACTIVE')) return send(reply, res, 403, code);
  if (res.status === 429 || res.status === 423) {
    return send(reply, res, 429, code === 'ACCOUNT_LOCKED' || res.status === 423 ? 'ACCOUNT_LOCKED' : 'RATE_LIMITED');
  }
  return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
}

/** MFA challenge failures (POST /auth/mfa/verify, /auth/mfa/email-code). */
function failMfa(reply: FastifyReply, res: AuthResponse) {
  const code = upstreamCode(res);
  if (res.status === 401 && code === 'MFA_CODE_INVALID') return send(reply, res, 401, 'INVALID_CODE');
  if (res.status === 401) {
    // MFA_TOKEN_INVALID / MFA_TOKEN_EXPIRED: the challenge is gone; start the login again.
    clearMfaCookie(reply);
    return send(reply, res, 401, 'MFA_EXPIRED');
  }
  if (res.status === 400 && code === 'MFA_METHOD_NOT_ALLOWED') return send(reply, res, 400, 'METHOD_NOT_ALLOWED');
  if (res.status === 400) return send(reply, res, 400, 'INVALID_CODE');
  if (res.status === 403 && code === 'USER_INACTIVE') return send(reply, res, 403, 'USER_INACTIVE');
  if (res.status === 429) return send(reply, res, 429, 'RATE_LIMITED');
  return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
}

export function registerSessionRoutes(app: FastifyInstance, deps: Deps) {
  const { config, store, auth, now } = deps;

  /** Revokes a pair that never became a BFF session (NOT_ADMIN, unreadable token). */
  const bestEffortLogout = async (req: FastifyRequest, accessToken: string, refreshToken: unknown) => {
    try {
      await auth.logout(accessToken, typeof refreshToken === 'string' ? refreshToken : undefined, requestContext(req));
    } catch {
      /* ignore */
    }
  };

  /** The mfaToken sealed in the admin_mfa cookie, or null when missing, tampered or expired. */
  function readMfaToken(req: FastifyRequest): string | null {
    const raw = req.cookies[MFA_COOKIE];
    if (!raw) return null;
    try {
      const p = JSON.parse(openToken(config.sessionKey, raw)) as { mfaToken?: unknown; exp?: unknown };
      if (typeof p.mfaToken === 'string' && typeof p.exp === 'number' && p.exp > now().getTime()) return p.mfaToken;
    } catch {
      /* undecryptable */
    }
    return null;
  }

  /** Claims of an upstream token, or null if it is not a readable JWT. */
  function safeClaims(accessToken: string) {
    try {
      return readClaims(accessToken);
    } catch {
      return null;
    }
  }

  async function openSession(
    reply: FastifyReply,
    state: SessionState,
    data: { userId: string; email: string; accessToken: string; refreshToken: string },
  ) {
    const csrfToken = newSessionId();
    const { id } = await store.create({ ...data, state, csrfToken });
    reply.setCookie(SESSION_COOKIE, id, {
      ...COOKIE_BASE,
      maxAge: config.absoluteHours * 3600,
    });
    return csrfToken;
  }

  app.post('/admin/api/session/login', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = str(body.email);
    const password = str(body.password);
    if (!email || !password) return reply.code(400).send({ code: 'BAD_REQUEST' });

    const res = await auth.login(email, password, requestContext(req));
    if (res.status !== 200) return failLogin(reply, res);

    if (res.body?.type === 'mfa_required') {
      const sealed = sealToken(
        config.sessionKey,
        JSON.stringify({ mfaToken: res.body.mfaToken, exp: now().getTime() + MFA_MAX_AGE_S * 1000 }),
      );
      reply.setCookie(MFA_COOKIE, sealed, { ...COOKIE_BASE, maxAge: MFA_MAX_AGE_S });
      return { state: 'mfa_required', methods: res.body.availableMethods ?? [] };
    }

    if (res.body?.type !== 'authenticated') return reply.code(502).send({ code: 'UPSTREAM_ERROR' });

    const { accessToken, refreshToken } = res.body;
    const claims = safeClaims(accessToken);
    if (!claims) {
      await bestEffortLogout(req, accessToken, refreshToken);
      return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
    }
    if (claims.role !== 'ADMIN') {
      await bestEffortLogout(req, accessToken, refreshToken);
      return reply.code(403).send({ code: 'NOT_ADMIN' });
    }
    const state: SessionState = claims.amr.includes('mfa') ? 'active' : 'mfa_enrollment';
    const userEmail = res.body.user?.email ?? claims.email ?? email;
    const csrfToken = await openSession(reply, state, {
      userId: claims.sub,
      email: userEmail,
      accessToken,
      refreshToken,
    });
    return { state, email: userEmail, csrfToken };
  });

  app.post('/admin/api/session/mfa', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const code = str(body.code);
    const method = str(body.method);
    if (!code || !method) return reply.code(400).send({ code: 'BAD_REQUEST' });

    const mfaToken = readMfaToken(req);
    if (!mfaToken) {
      clearMfaCookie(reply);
      return reply.code(401).send({ code: 'MFA_EXPIRED' });
    }

    const res = await auth.mfaVerify(mfaToken, code, method, requestContext(req));
    if (res.status !== 200) return failMfa(reply, res);
    if (res.body?.type !== 'authenticated') return reply.code(502).send({ code: 'UPSTREAM_ERROR' });

    const { accessToken, refreshToken } = res.body;
    clearMfaCookie(reply);
    const claims = safeClaims(accessToken);
    if (!claims) {
      await bestEffortLogout(req, accessToken, refreshToken);
      return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
    }
    if (claims.role !== 'ADMIN' || !claims.amr.includes('mfa')) {
      await bestEffortLogout(req, accessToken, refreshToken);
      return reply.code(403).send({ code: 'NOT_ADMIN' });
    }
    const email = res.body.user?.email ?? claims.email ?? '';
    const csrfToken = await openSession(reply, 'active', {
      userId: claims.sub,
      email,
      accessToken,
      refreshToken,
    });
    return { state: 'active', email, csrfToken };
  });

  // Login step 2 with EMAIL: asks auth to e-mail the code. No session yet, so no CSRF (like /mfa).
  app.post('/admin/api/session/mfa/email-code', async (req, reply) => {
    const mfaToken = readMfaToken(req);
    if (!mfaToken) {
      clearMfaCookie(reply);
      return reply.code(401).send({ code: 'MFA_EXPIRED' });
    }
    const res = await auth.mfaEmailCode(mfaToken, requestContext(req));
    if (res.status !== 200) return failMfa(reply, res);
    return { sent: true };
  });

  app.get('/admin/api/session', async (req, reply) => {
    const s = requireSession(req, reply);
    if (!s) return reply;
    return { state: s.state, email: s.email, csrfToken: s.csrfToken };
  });

  app.delete('/admin/api/session', async (req, reply) => {
    const s = requireSession(req, reply);
    if (!s) return reply;
    await revokeUpstream({ auth, store, now }, s, req);
    await store.destroy(s.id);
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.post('/admin/api/session/mfa-setup', async (req, reply) => {
    const s = requireSession(req, reply);
    if (!s) return reply;
    if (s.state !== 'mfa_enrollment') return reply.code(403).send({ code: 'NOT_ENROLLMENT' });
    const res = await callWithRefresh({ auth, store, now }, req, reply, (t) => auth.mfaSetup(t, requestContext(req)));
    if (!res) return reply;
    if (res.status !== 200 || typeof res.body?.qrCodeUrl !== 'string') {
      return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
    }
    return { qrCodeUrl: res.body.qrCodeUrl };
  });

  app.post('/admin/api/session/mfa-setup/verify', async (req, reply) => {
    const s = requireSession(req, reply);
    if (!s) return reply;
    if (s.state !== 'mfa_enrollment') return reply.code(403).send({ code: 'NOT_ENROLLMENT' });
    const code = str(((req.body ?? {}) as Record<string, unknown>).code);
    if (!code) return reply.code(400).send({ code: 'BAD_REQUEST' });
    const res = await callWithRefresh({ auth, store, now }, req, reply, (t) =>
      auth.mfaVerifySetup(t, code, requestContext(req)),
    );
    if (!res) return reply;
    if (res.status === 200 && Array.isArray(res.body?.recoveryCodes)) {
      // The auth-api revokes the user's sessions; ours is useless now.
      await store.destroy(s.id);
      clearSessionCookie(reply);
      return { recoveryCodes: res.body.recoveryCodes };
    }
    // Wrong code: auth answers 401 MFA_CODE_INVALID (not a token problem, so callWithRefresh passed it
    // through); a malformed code is 400 VALIDATION_ERROR. Either way the session stays.
    if ((res.status === 401 && upstreamCode(res) === 'MFA_CODE_INVALID') || res.status === 400) {
      return reply.code(400).send({ code: 'INVALID_CODE' });
    }
    if (res.status === 429) return reply.code(429).send({ code: 'RATE_LIMITED' });
    return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
  });
}
