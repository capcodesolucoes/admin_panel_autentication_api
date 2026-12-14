import type { FastifyInstance } from 'fastify';
import { requestContext } from '../app.js';
import { callWithRefresh, type UpstreamDeps } from '../upstream.js';

interface Route {
  method: string;
  pattern: RegExp;
}

const P = '[^/]+';
const r = (method: string, path: string): Route => ({ method, pattern: new RegExp(`^${path}$`) });

/** Closed list; anything else is 404 NOT_ALLOWED with no upstream call. */
export const ROUTES: Route[] = [
  r('GET', '/admin/applications'),
  r('POST', '/admin/applications'),
  r('GET', `/admin/applications/${P}`),
  r('PATCH', `/admin/applications/${P}`),
  r('GET', `/admin/applications/${P}/history`),
  r('POST', `/admin/applications/${P}/email-preview`),
  r('GET', '/admin/products'),
  r('POST', '/admin/products'),
  r('GET', `/admin/products/${P}`),
  r('PATCH', `/admin/products/${P}`),
  r('GET', `/admin/products/${P}/history`),
  r('GET', '/client-apps'),
  r('POST', '/client-apps'),
  r('GET', `/client-apps/${P}`),
  r('PATCH', `/client-apps/${P}`),
  r('GET', `/client-apps/${P}/history`),
  r('GET', '/users'),
  r('PATCH', `/users/${P}`),
];

const USER_PATCH = /^\/users\/[^/]+$/;
const BAD_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$)|%2f|%5c|\\/i;

export function registerProxyRoutes(app: FastifyInstance, deps: UpstreamDeps) {
  app.all('/admin/api/auth/*', async (req, reply) => {
    const rawPath = req.url.split('?')[0] ?? '';
    const path = rawPath.slice('/admin/api/auth'.length);
    const allowed =
      !BAD_SEGMENT.test(path) && ROUTES.some((rt) => rt.method === req.method && rt.pattern.test(path));
    if (!allowed) return reply.code(404).send({ code: 'NOT_ALLOWED' });

    if (req.method === 'PATCH' && USER_PATCH.test(path)) {
      const b = req.body;
      const ok =
        b !== null && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).every((k) => k === 'role');
      if (!ok) return reply.code(400).send({ code: 'ROLE_ONLY' });
    }

    const query: Record<string, string> = {};
    for (const [k, v] of Object.entries((req.query ?? {}) as Record<string, unknown>)) {
      const s = Array.isArray(v) ? v[v.length - 1] : v;
      if (typeof s === 'string') query[k] = s;
    }
    const ifMatch = typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : undefined;
    const ctx = requestContext(req);

    const res = await callWithRefresh(deps, req, reply, (accessToken) =>
      deps.auth.request(req.method, path, { accessToken, body: req.body ?? undefined, query, ifMatch, ctx }),
    );
    if (!res) return reply;

    const etag = res.headers['etag'];
    if (etag) reply.header('etag', etag);
    if (res.status === 412) {
      const extra = res.body && typeof res.body === 'object' ? res.body : {};
      return reply.code(412).send({ ...extra, code: 'PRECONDITION_FAILED' });
    }
    if (res.status === 204 || res.body === null) return reply.code(res.status).send();
    return reply.code(res.status).send(res.body);
  });
}
