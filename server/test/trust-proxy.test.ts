import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, requestContext } from '../src/app.js';
import { AuthClient } from '../src/auth-client.js';
import { loadConfig } from '../src/config.js';
import { MemorySessionStore } from '../src/session/memory-store.js';

const env = { AUTH_API_URL: 'http://127.0.0.1:1', SESSION_KEY: 'ab'.repeat(32), DATABASE_URL: 'postgres://x' };
let app: FastifyInstance;
afterEach(() => app.close());

async function ipFor(extra: Record<string, string>, xff: string) {
  const config = loadConfig({ ...env, ...extra });
  app = buildApp({ config, store: new MemorySessionStore(), auth: new AuthClient(config.authApiUrl), logger: false });
  app.get('/__probe', async (req) => ({ ip: req.ip, ctx: requestContext(req) }));
  await app.ready();
  const res = await app.inject({ method: 'GET', url: '/__probe', headers: { 'x-forwarded-for': xff } });
  return res.json() as { ip: string; ctx: { forwardedFor: string } };
}

describe('trust proxy', () => {
  it('without TRUSTED_PROXY_CIDRS a spoofed XFF does not change req.ip', async () => {
    const r = await ipFor({}, '6.6.6.6, 203.0.113.7');
    expect(r.ip).toBe('127.0.0.1');
  });

  it('with the proxy CIDR trusted, the spoofed leftmost entry is still ignored', async () => {
    // inject peer is 127.0.0.1; walk from the right: 203.0.113.7 is the first untrusted hop.
    const r = await ipFor({ TRUSTED_PROXY_CIDRS: '127.0.0.1' }, '6.6.6.6, 203.0.113.7');
    expect(r.ip).toBe('203.0.113.7');
  });

  it('forwards the incoming XFF verbatim, and falls back to req.ip when absent', async () => {
    const xff = '6.6.6.6, 203.0.113.7, 172.30.0.2';
    expect((await ipFor({}, xff)).ctx.forwardedFor).toBe(xff);
    await app.close();
    const config = loadConfig(env);
    app = buildApp({ config, store: new MemorySessionStore(), auth: new AuthClient(config.authApiUrl), logger: false });
    app.get('/__probe', async (req) => requestContext(req));
    const res = await app.inject({ method: 'GET', url: '/__probe' });
    expect(res.json().forwardedFor).toBe('127.0.0.1');
  });
});
