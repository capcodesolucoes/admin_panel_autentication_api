import type { FastifyReply, FastifyRequest } from 'fastify';
import { clearSessionCookie, requestContext } from './app.js';
import type { AuthClient, AuthResponse } from './auth-client.js';
import type { Session, SessionStore } from './session/store.js';

export interface UpstreamDeps {
  auth: AuthClient;
  store: SessionStore;
  now?: () => Date;
}

/**
 * 401 codes that mean "this access token no longer works" (auth middlewares/auth.middleware.ts and
 * the domain error map in src/app.ts). Any other 401 (e.g. MFA_CODE_INVALID) is a real answer from
 * the route and is handed back to the caller untouched.
 */
const TOKEN_401_CODES = new Set([
  'MISSING_TOKEN',
  'INVALID_TOKEN',
  'TOKEN_EXPIRED',
  'TOKEN_REVOKED',
  'SESSION_REVOKED',
  'USER_INACTIVE',
]);

/** True for a 401 about the access token. A 401 without a code is treated as one (fail closed). */
export function isTokenRejection(res: AuthResponse): boolean {
  if (res.status !== 401) return false;
  const code = (res.body as { code?: unknown } | null)?.code;
  return typeof code !== 'string' || TOKEN_401_CODES.has(code);
}

/** In-flight refreshes by session id, so concurrent 401s share one (refresh tokens rotate). */
const inflight = new Map<string, Promise<boolean>>();

async function refreshTokens(deps: UpstreamDeps, session: Session, req: FastifyRequest): Promise<boolean> {
  const running = inflight.get(session.id);
  if (running) return running;
  const p = (async () => {
    // A refresh that already finished may have rotated the tokens after our snapshot was taken.
    const stored = await deps.store.get(session.id, (deps.now ?? (() => new Date()))());
    if (!stored) return false;
    if (stored.accessToken !== session.accessToken || stored.refreshToken !== session.refreshToken) return true;
    const res = await deps.auth.refresh(session.refreshToken, requestContext(req));
    const accessToken = res.body?.accessToken;
    const refreshToken = res.body?.refreshToken;
    if (res.status !== 200 || typeof accessToken !== 'string' || typeof refreshToken !== 'string') return false;
    await deps.store.updateTokens(session.id, accessToken, refreshToken);
    return true;
  })().finally(() => inflight.delete(session.id));
  inflight.set(session.id, p);
  return p;
}

/** Destroys the session and answers 401 SESSION_EXPIRED. */
export async function expireSession(deps: UpstreamDeps, session: Session, reply: FastifyReply) {
  await deps.store.destroy(session.id);
  clearSessionCookie(reply);
  return reply.code(401).send({ code: 'SESSION_EXPIRED' });
}

/**
 * Runs `call` with the session's access token. On upstream 401 it refreshes once and retries once.
 * Returns the upstream response, or `null` when the session could not be kept alive; in that case the
 * session is destroyed and 401 SESSION_EXPIRED has already been sent on `reply`.
 * `req.adminSession` is updated with the new tokens so later calls in the same request reuse them.
 */
export async function callWithRefresh(
  deps: UpstreamDeps,
  req: FastifyRequest,
  reply: FastifyReply,
  call: (accessToken: string) => Promise<AuthResponse>,
): Promise<AuthResponse | null> {
  const session = req.adminSession;
  if (!session) {
    clearSessionCookie(reply);
    reply.code(401).send({ code: 'SESSION_EXPIRED' });
    return null;
  }
  const first = await call(session.accessToken);
  if (!isTokenRejection(first)) return first;

  if (!(await refreshTokens(deps, session, req))) {
    await expireSession(deps, session, reply);
    return null;
  }
  const fresh = await deps.store.get(session.id, (deps.now ?? (() => new Date()))());
  if (!fresh) {
    await expireSession(deps, session, reply);
    return null;
  }
  req.adminSession = { ...fresh, id: session.id };
  const second = await call(fresh.accessToken);
  if (isTokenRejection(second)) {
    await expireSession(deps, session, reply);
    return null;
  }
  return second;
}

/**
 * Revokes the session upstream (POST /auth/logout). If the access token has expired, refreshes once
 * and revokes with the new pair. Never throws; the caller destroys the local session regardless.
 */
export async function revokeUpstream(deps: UpstreamDeps, session: Session, req: FastifyRequest): Promise<void> {
  const ctx = requestContext(req);
  try {
    const res = await deps.auth.logout(session.accessToken, session.refreshToken, ctx);
    if (!isTokenRejection(res)) return;
    if (!(await refreshTokens(deps, session, req))) return;
    const fresh = await deps.store.get(session.id, (deps.now ?? (() => new Date()))());
    if (fresh) await deps.auth.logout(fresh.accessToken, fresh.refreshToken, ctx);
  } catch {
    /* best effort */
  }
}
