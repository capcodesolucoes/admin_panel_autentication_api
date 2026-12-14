import type { FastifyInstance, FastifyReply } from 'fastify';
import { MFA_COOKIE, SESSION_COOKIE, clearSessionCookie, requestContext } from '../app.js';
import type { AuthClient, AuthResponse } from '../auth-client.js';
import { readClaims } from '../claims.js';
import type { Config } from '../config.js';
import { newSessionId, openToken, sealToken } from '../crypto.js';
import type { SessionState, SessionStore } from '../session/store.js';
import { callWithRefresh } from '../upstream.js';

interface Deps {
  config: Config;
  store: SessionStore;
  auth: AuthClient;
  now: () => Date;
}

const MFA_MAX_AGE_S = 300;
const COOKIE_BASE = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/admin' };

const UPSTREAM_CODES: Record<number, string> = {
  401: 'INVALID_CREDENTIALS',
  423: 'ACCOUNT_LOCKED',
  429: 'RATE_LIMITED',
};

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Maps a failed auth response onto the browser response (same status for 401/423/429). */
function failFromAuth(reply: FastifyReply, res: AuthResponse) {
  const code = UPSTREAM_CODES[res.status];
  if (!code) return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
  const retry = res.headers['retry-after'];
  if (retry) reply.header('retry-after', retry);
  return reply.code(res.status).send({ code });
}

export function registerSessionRoutes(app: FastifyInstance, deps: Deps) {
  const { config, store, auth, now } = deps;

  const bestEffortLogout = async (accessToken: string) => {
    try {
      await auth.logout(accessToken);
    } catch {
      /* ignore */
    }
  };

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
    if (res.status !== 200) return failFromAuth(reply, res);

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
      await bestEffortLogout(accessToken);
      return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
    }
    if (claims.role !== 'ADMIN') {
      await bestEffortLogout(accessToken);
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

    let mfaToken: string | null = null;
    const raw = req.cookies[MFA_COOKIE];
    if (raw) {
      try {
        const p = JSON.parse(openToken(config.sessionKey, raw)) as { mfaToken?: unknown; exp?: unknown };
        if (typeof p.mfaToken === 'string' && typeof p.exp === 'number' && p.exp > now().getTime()) {
          mfaToken = p.mfaToken;
        }
      } catch {
        /* undecryptable */
      }
    }
    if (!mfaToken) {
      reply.clearCookie(MFA_COOKIE, { path: '/admin' });
      return reply.code(401).send({ code: 'MFA_EXPIRED' });
    }

    const res = await auth.mfaVerify(mfaToken, code, method, requestContext(req));
    if (res.status !== 200) return failFromAuth(reply, res);
    if (res.body?.type !== 'authenticated') return reply.code(502).send({ code: 'UPSTREAM_ERROR' });

    const { accessToken, refreshToken } = res.body;
    reply.clearCookie(MFA_COOKIE, { path: '/admin' });
    const claims = safeClaims(accessToken);
    if (!claims) {
      await bestEffortLogout(accessToken);
      return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
    }
    if (claims.role !== 'ADMIN' || !claims.amr.includes('mfa')) {
      await bestEffortLogout(accessToken);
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

  app.get('/admin/api/session', async (req) => {
    const s = req.adminSession!;
    return { state: s.state, email: s.email, csrfToken: s.csrfToken };
  });

  app.delete('/admin/api/session', async (req, reply) => {
    const s = req.adminSession!;
    await bestEffortLogout(s.accessToken);
    await store.destroy(s.id);
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.post('/admin/api/session/mfa-setup', async (req, reply) => {
    const s = req.adminSession!;
    if (s.state !== 'mfa_enrollment') return reply.code(403).send({ code: 'NOT_ENROLLMENT' });
    const res = await callWithRefresh({ auth, store, now }, req, reply, (t) => auth.mfaSetup(t, requestContext(req)));
    if (!res) return reply;
    if (res.status !== 200 || typeof res.body?.qrCodeUrl !== 'string') {
      return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
    }
    return { qrCodeUrl: res.body.qrCodeUrl };
  });

  app.post('/admin/api/session/mfa-setup/verify', async (req, reply) => {
    const s = req.adminSession!;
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
    if (res.status === 400 || res.status === 422) return reply.code(400).send({ code: 'INVALID_CODE' });
    if (res.status === 429) return reply.code(429).send({ code: 'RATE_LIMITED' });
    return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
  });
}
