import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { resolve, sep } from 'node:path';
import type { AuthClient, RequestContext } from './auth-client.js';
import type { Config } from './config.js';
import { safeEqual } from './crypto.js';
import { registerProxyRoutes } from './routes/proxy.js';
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
const ADMIN = '/admin/';
const CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const CSRF_EXEMPT = new Set(['/admin/api/session/login', '/admin/api/session/mfa']);

export function requestContext(req: FastifyRequest): RequestContext {
  const xff = req.headers['x-forwarded-for'];
  const ua = req.headers['user-agent'];
  return {
    // Verbatim: auth applies its own TRUSTED_PROXY_CIDRS walk. Never rebuilt from the leftmost entry.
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

  // req.ip walks X-Forwarded-For from the right and stops at the first hop outside
  // TRUSTED_PROXY_CIDRS (compose: 172.30.0.0/24), so client-supplied leftmost entries are
  // ignored. With no CIDRs configured nothing is trusted and req.ip is the socket peer.
  const trustProxy = config.trustedProxyCidrs.length > 0 ? config.trustedProxyCidrs : false;
  const app = Fastify({ logger, trustProxy });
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

    await store.touch(sid, now());
  });

  // Security headers: nosniff / no framing / no referrer everywhere; CSP only on HTML.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    const type = reply.getHeader('content-type');
    if (typeof type === 'string' && type.startsWith('text/html')) {
      reply.header('content-security-policy', CSP);
    }
    return payload;
  });

  // No session, no DB: used by the container HEALTHCHECK.
  app.get('/admin/health', async () => ({ ok: true }));
  app.get('/admin', async (_req, reply) => reply.redirect('/admin/'));

  const staticRoot = resolve(config.staticDir);
  app.register(fastifyStatic, {
    root: staticRoot,
    prefix: ADMIN,
    cacheControl: false,
    setHeaders(reply, filePath) {
      if (filePath.includes(`${sep}assets${sep}`)) {
        reply.header('cache-control', 'public, max-age=31536000, immutable');
      } else {
        reply.header('cache-control', 'no-store');
      }
    },
  });

  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    const last = path.slice(path.lastIndexOf('/') + 1);
    const isSpaRoute =
      req.method === 'GET' && path.startsWith(ADMIN) && !path.startsWith(API) && !last.includes('.');
    if (isSpaRoute) {
      return reply.header('cache-control', 'no-store').type('text/html; charset=utf-8').sendFile('index.html');
    }
    return reply.code(404).send({ code: 'NOT_FOUND' });
  });

  registerSessionRoutes(app, { config, store, auth: deps.auth, now });

  registerProxyRoutes(app, { auth: deps.auth, store, now });

  return app;
}
