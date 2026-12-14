import type { FastifyReply, FastifyRequest } from 'fastify';
import { clearSessionCookie, requestContext } from './app.js';
import type { AuthClient, AuthResponse } from './auth-client.js';
import type { Session, SessionStore } from './session/store.js';

export interface UpstreamDeps {
  auth: AuthClient;
  store: SessionStore;
  now?: () => Date;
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
  const session = req.adminSession!;
  const first = await call(session.accessToken);
  if (first.status !== 401) return first;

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
  if (second.status === 401) {
    await expireSession(deps, session, reply);
    return null;
  }
  return second;
}
