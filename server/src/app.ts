import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import type { AuthClient, RequestContext } from './auth-client.js';
import type { Config } from './config.js';
import { safeEqual } from './crypto.js';
import { registerSessionRoutes } from './routes/session.js';
import type { Session, SessionStore } from './session/store.js';

export const SESSION_COOKIE = 'admin_session';
export const MFA_COOKIE = 'admin_mfa';

export interface AppDeps {
  config: Config;
  store: SessionStore;
  auth: AuthClient;
  now?: () => Date;
  /** `false` silences logs; `stream` lets tests capture them. Redaction is always applied. */
  logger?: false | { level?: string; stream?: NodeJS.WritableStream };
}

declare module 'fastify' {
  interface FastifyRequest {
    adminSession: Session | null;
  }
}

const API = '/admin/api/';
const CSRF_EXEMPT = new Set(['/admin/api/session/login', '/admin/api/session/mfa']);

export function requestContext(req: FastifyRequest): RequestContext {
  const xff = req.headers['x-forwarded-for'];
  const ua = req.headers['user-agent'];
  return {
    forwardedFor: (Array.isArray(xff) ? xff.join(', ') : xff) || req.ip,
    userAgent: typeof ua === 'string' ? ua : undefined,
  };
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/admin' });
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { config, store } = deps;
  const now = deps.now ?? (() => new Date());

  const logger =
    deps.logger === false
      ? false
      : {
          level: deps.logger?.level ?? 'info',
          ...(deps.logger?.stream ? { stream: deps.logger.stream } : {}),
          redact: [
            'req.headers.cookie',
            'req.headers.authorization',
            'req.headers["x-csrf-token"]',
            'res.headers["set-cookie"]',
          ],
        };

  const app = Fastify({ logger });
  app.register(cookie);
  app.decorateRequest('adminSession', null);

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith(API)) return;
    const method = req.method;
    const isLoginOrMfa = CSRF_EXEMPT.has(path);

    if (isLoginOrMfa) return;

    const sid = req.cookies[SESSION_COOKIE];
    const session = sid ? await store.get(sid, now()) : null;
    if (!session || !sid) {
      clearSessionCookie(reply);
      return reply.code(401).send({ code: 'SESSION_EXPIRED' });
    }
    await store.touch(sid, now());
    req.adminSession = { ...session, id: sid };

    if (session.state === 'mfa_enrollment' && path.startsWith('/admin/api/auth/')) {
      return reply.code(403).send({ code: 'MFA_REQUIRED' });
    }

    if (method !== 'GET' && method !== 'HEAD') {
      const header = req.headers['x-csrf-token'];
      if (typeof header !== 'string' || !safeEqual(header, session.csrfToken)) {
        return reply.code(403).send({ code: 'CSRF' });
      }
    }
  });

  registerSessionRoutes(app, { config, store, auth: deps.auth, now });

  // Placeholder: Task 4 replaces this with the real proxy.
  app.all('/admin/api/auth/*', async (_req, reply) => reply.code(404).send({ code: 'NOT_ALLOWED' }));

  return app;
}
