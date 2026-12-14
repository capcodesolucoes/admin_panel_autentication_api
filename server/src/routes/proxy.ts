import type { FastifyInstance } from 'fastify';
import { requestContext, requireSession } from '../app.js';
import { callWithRefresh, type UpstreamDeps } from '../upstream.js';

interface Route {
  /** method the browser uses */
  method: string;
  pattern: RegExp;
  /** method sent to auth, when it differs from the browser's */
  upstreamMethod?: string;
  /** body must be exactly `{ role: 'ADMIN' | 'USER' }`, with the self/last-admin guards */
  roleChange?: boolean;
}

const P = '[^/]+';
const r = (method: string, path: string, extra: Partial<Route> = {}): Route => ({
  method,
  pattern: new RegExp(`^${path}$`),
  ...extra,
});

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
  // auth only has PUT /users/:id (user.routes.ts); the browser keeps PATCH for a role-only change.
  r('PATCH', `/users/${P}`, { upstreamMethod: 'PUT', roleChange: true }),
];

const PREFIX = '/admin/api/auth';
const BAD_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$)|%2f|%5c|\\|#/i;
const ROLES = new Set(['ADMIN', 'USER']);

export function registerProxyRoutes(app: FastifyInstance, deps: UpstreamDeps) {
  app.all(`${PREFIX}/*`, async (req, reply) => {
    const session = requireSession(req, reply);
    if (!session) return reply;
    const rawPath = req.url.split('?')[0] ?? '';
    // The router decodes the path; only the literal prefix is accepted so the raw slice below is exact.
    if (!rawPath.startsWith(`${PREFIX}/`)) return reply.code(404).send({ code: 'NOT_ALLOWED' });
    const path = rawPath.slice(PREFIX.length);
    const route = BAD_SEGMENT.test(path)
      ? undefined
      : ROUTES.find((rt) => rt.method === req.method && rt.pattern.test(path));
    if (!route) return reply.code(404).send({ code: 'NOT_ALLOWED' });

    if (route.roleChange) {
      const b = req.body as Record<string, unknown> | null | undefined;
      const ok =
        b !== null &&
        typeof b === 'object' &&
        !Array.isArray(b) &&
        Object.keys(b).length === 1 &&
        typeof b.role === 'string' &&
        ROLES.has(b.role);
      if (!ok) return reply.code(400).send({ code: 'ROLE_ONLY' });

      if (b.role === 'USER') {
        const targetId = decodeURIComponent(path.slice('/users/'.length));
        if (targetId === session.userId) return reply.code(409).send({ code: 'SELF_DEMOTION' });
        // Only ACTIVE admins count. A target missing from this list is an inactive admin or not an
        // admin at all: demoting it never lowers the active count, so it is forwarded. A target
        // beyond the first 100 implies total > 100, so it is safe as well.
        const list = await callWithRefresh(deps, req, reply, (accessToken) =>
          deps.auth.request('GET', '/users', {
            accessToken,
            query: { role: 'ADMIN', status: 'ACTIVE', limit: '100' },
            ctx: requestContext(req),
          }),
        );
        if (!list) return reply;
        const body = list.body as { data?: { id?: string }[]; total?: number } | null;
        if (list.status < 200 || list.status >= 300 || !body || !Array.isArray(body.data)) {
          return reply.code(502).send({ code: 'UPSTREAM_ERROR' });
        }
        const isActiveAdmin = body.data.some((u) => u.id === targetId);
        if (isActiveAdmin && (typeof body.total !== 'number' || body.total <= 1)) {
          return reply.code(409).send({ code: 'LAST_ADMIN' });
        }
      }
    }

    const query: Record<string, string> = {};
    for (const [k, v] of Object.entries((req.query ?? {}) as Record<string, unknown>)) {
      const s = Array.isArray(v) ? v[v.length - 1] : v;
      if (typeof s === 'string') query[k] = s;
    }
    const ifMatch = typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : undefined;
    const ctx = requestContext(req);
    const method = route.upstreamMethod ?? req.method;

    const res = await callWithRefresh(deps, req, reply, (accessToken) =>
      deps.auth.request(method, path, { accessToken, body: req.body ?? undefined, query, ifMatch, ctx }),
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
